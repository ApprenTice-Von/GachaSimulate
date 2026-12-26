use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::io::{self, Cursor};

use super::*;

const INDEX: &str = "https://example.test/dist/index.json";

type Reply = Response<Cursor<Vec<u8>>>;

fn reply(status: u16, headers: &[(&str, &str)], body: &[u8]) -> Reply {
    let mut builder = Response::builder().status(status);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    builder.body(Cursor::new(body.to_vec())).unwrap()
}

#[derive(Default)]
struct Http {
    replies: RefCell<VecDeque<Reply>>,
    urls: RefCell<Vec<String>>,
}

impl Http {
    fn new(replies: impl IntoIterator<Item = Reply>) -> Self {
        Self {
            replies: RefCell::new(replies.into_iter().collect()),
            ..Self::default()
        }
    }

    fn download(&self, url: &str, limit: usize) -> Result<Vec<u8>, DesktopError> {
        self.download_resolved(url, limit, false)
            .map(|(bytes, _)| bytes)
    }

    fn download_resolved(
        &self,
        url: &str,
        limit: usize,
        same_origin_redirects: bool,
    ) -> Result<(Vec<u8>, String), DesktopError> {
        let start = Instant::now();
        download_with(
            url,
            limit,
            same_origin_redirects,
            |url, _| {
                self.urls.borrow_mut().push(url.to_string());
                Ok(self
                    .replies
                    .borrow_mut()
                    .pop_front()
                    .expect("unexpected HTTP request"))
            },
            || start,
        )
    }
}

#[test]
fn rejects_initial_http_and_redirect_downgrades_before_requesting_them() {
    let http = Http::default();
    assert!(http
        .download("http://example.test/", 8)
        .unwrap_err()
        .message
        .contains("HTTPS"));
    assert!(http.urls.borrow().is_empty());
    let http = Http::new([reply(302, &[("location", "http://example.test/")], b"")]);
    assert!(http
        .download(INDEX, 8)
        .unwrap_err()
        .message
        .contains("HTTPS"));
    assert_eq!(&*http.urls.borrow(), &[INDEX]);
    assert!(HttpsConfigDownloader::new()
        .download("http://example.test/", 1)
        .is_err());
}

#[test]
fn accepts_five_relative_redirects_and_rejects_a_sixth() {
    let redirect = || reply(307, &[("location", "../other/index.json")], b"");
    let responses = std::iter::repeat_with(redirect).take(CONFIG_REDIRECT_LIMIT);
    let http = Http::new(responses.chain([reply(200, &[], b"index")]));
    let (body, effective_url) = http.download_resolved(INDEX, 5, false).unwrap();
    assert_eq!(body, b"index");
    assert_eq!(effective_url, "https://example.test/other/index.json");
    let urls = http.urls.borrow();
    assert_eq!(urls.len(), 6);
    assert_eq!(urls[1], "https://example.test/other/index.json");

    let http = Http::new(std::iter::repeat_with(redirect).take(CONFIG_REDIRECT_LIMIT + 1));
    assert!(http
        .download(INDEX, 5)
        .unwrap_err()
        .message
        .contains("exceeded 5 redirects"));
    assert_eq!(http.urls.borrow().len(), 6);

    let http = Http::new([reply(302, &[], b"")]);
    assert!(http
        .download(INDEX, 5)
        .unwrap_err()
        .message
        .contains("Location"));
}

#[test]
fn fails_directly_on_http_429_without_retrying() {
    let http = Http::new([reply(429, &[("retry-after", "1")], b"rate limited")]);
    assert!(http
        .download(INDEX, 16)
        .unwrap_err()
        .message
        .contains("HTTP 429"));
    assert_eq!(&*http.urls.borrow(), &[INDEX]);
}

#[test]
fn rejects_non_success_and_bounds_body_reads_to_limit_plus_one() {
    let http = Http::new([reply(404, &[], b"not found")]);
    assert!(http
        .download(INDEX, 2)
        .unwrap_err()
        .message
        .contains("HTTP 404"));

    struct EndlessBody<'a>(&'a Cell<usize>);
    impl Read for EndlessBody<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            buffer.fill(0);
            self.0.set(self.0.get() + buffer.len());
            Ok(buffer.len())
        }
    }
    let read = Cell::new(0);
    let error = download_with(
        INDEX,
        16,
        false,
        |_, _| Ok(Response::new(EndlessBody(&read))),
        Instant::now,
    )
    .unwrap_err();
    assert!(error.message.contains("exceeds 16 bytes"));
    assert_eq!(read.get(), 17);
}

#[test]
fn rejects_each_cross_origin_package_redirect_before_requesting_it() {
    for location in [
        "https://cdn.example.test/back",
        "https://example.test:8443/back",
    ] {
        let http = Http::new([
            reply(302, &[("location", "next")], b""),
            reply(302, &[("location", location)], b""),
        ]);
        let error = http.download_resolved(INDEX, 8, true).unwrap_err();
        assert!(error.message.contains("stay on the package origin"));
        assert_eq!(
            &*http.urls.borrow(),
            &[INDEX, "https://example.test/dist/next"]
        );
    }
    let redirect = "https://cdn.example.test/index.json";
    let http = Http::new([
        reply(302, &[("location", redirect)], b""),
        reply(200, &[], b"index"),
    ]);
    assert_eq!(http.download_resolved(INDEX, 8, false).unwrap().1, redirect);
}

#[test]
fn redirect_hops_share_the_same_deadline() {
    let start = Instant::now();
    let elapsed = Cell::new(Duration::ZERO);
    let requests = RefCell::new(Vec::new());
    let error = download_with(
        INDEX,
        8,
        false,
        |_, remaining| {
            let mut requests = requests.borrow_mut();
            requests.push(remaining);
            Ok(match requests.len() {
                1 => {
                    elapsed.set(Duration::from_secs(12));
                    reply(302, &[("location", "next")], b"")
                }
                2 => {
                    elapsed.set(CONFIG_DOWNLOAD_TIMEOUT);
                    reply(302, &[("location", "late")], b"")
                }
                _ => panic!("unexpected HTTP request after the deadline"),
            })
        },
        || start + elapsed.get(),
    )
    .unwrap_err();
    assert!(error.message.contains("timed out"));
    assert_eq!(requests.into_inner(), [30, 18].map(Duration::from_secs));
}

#[test]
fn deadline_expires_during_body_reads_even_after_successful_headers() {
    struct SlowBody<'a>(&'a Cell<Duration>);
    impl Read for SlowBody<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            self.0.set(self.0.get() + Duration::from_secs(8));
            buffer[0] = b'x';
            Ok(1)
        }
    }
    let start = Instant::now();
    let elapsed = Cell::new(Duration::ZERO);
    let error = download_with(
        INDEX,
        8,
        false,
        |_, _| {
            elapsed.set(Duration::from_secs(14));
            Ok(Response::new(SlowBody(&elapsed)))
        },
        || start + elapsed.get(),
    )
    .unwrap_err();
    assert!(error.message.contains("timed out"));
    assert_eq!(elapsed.get(), CONFIG_DOWNLOAD_TIMEOUT);
}
