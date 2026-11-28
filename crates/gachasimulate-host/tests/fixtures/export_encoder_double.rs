use std::{
    env, fs,
    io::{self, Read, Write},
    path::PathBuf,
    process::ExitCode,
    thread,
    time::Duration,
};

fn main() -> ExitCode {
    let partial = PathBuf::from(env::args_os().last().unwrap());
    let root = partial.parent().unwrap();
    match fs::read_to_string(root.join("mode")).unwrap().as_str() {
        "block-write" => {
            io::stdin().read_exact(&mut [0]).unwrap();
            fs::write(root.join("reading"), b"").unwrap();
            // Leave the rest of the frame in the pipe until the host terminates us.
            thread::sleep(Duration::from_secs(15));
        }
        "noisy-failure" => {
            let frame_bytes = 3840 * 2160 * 4;
            let read = io::copy(&mut io::stdin().lock().take(frame_bytes), &mut io::sink()).unwrap();
            assert_eq!(read, frame_bytes);
            while !root.join("crash").exists() {
                thread::sleep(Duration::from_millis(10));
            }
            let mut stderr = io::stderr().lock();
            stderr.write_all(b"discarded stderr prefix\n").unwrap();
            stderr.write_all(&[b'x'; 96 * 1024]).unwrap();
            stderr.write_all(b"\nencoder stderr tail\n").unwrap();
        }
        "verify-frame-order" => {
            let frame_bytes = 64 * 64 * 4;
            let mut buf = vec![0u8; frame_bytes];
            let mut tags = Vec::new();
            loop {
                match io::stdin().read_exact(&mut buf) {
                    Ok(()) => {
                        tags.push(buf[0]);
                        // Verify entire frame carries the same frame index in byte 0 of every pixel.
                        for pixel in buf.as_chunks::<4>().0 {
                            assert_eq!(pixel[0], buf[0]);
                            assert_eq!(pixel[1], 255 - buf[0]);
                            assert_eq!(pixel[3], 255);
                        }
                    }
                    Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => break,
                    Err(err) => panic!("read frame failed: {err}"),
                }
            }
            fs::write(root.join("received_frames.bin"), &tags).unwrap();
            fs::write(partial, b"encoded video").unwrap();
            return ExitCode::SUCCESS;
        }
        "success" | "block-finalizing" => {
            io::copy(&mut io::stdin().lock(), &mut io::sink()).unwrap();
            if fs::read_to_string(root.join("mode")).unwrap() == "block-finalizing" {
                fs::write(root.join("finalizing"), b"").unwrap();
                thread::sleep(Duration::from_secs(15));
            }
            fs::write(partial, b"encoded video").unwrap();
            return ExitCode::SUCCESS;
        }
        _ => panic!("unknown encoder test mode"),
    }
    ExitCode::FAILURE
}
