use std::{fs::File, io::Seek};

use gachasimulate_engine::{
    analyze_gsr_file, analyze_gsr_file_with_json, analyze_gsr_reader, analyze_gsr_reader_with_json,
    Analysis, GsrError, GsrHeaderMeta, GSR_CHUNK_HEADER_BYTES, GSR_RECORD_BYTES, GSR_TRAILER_BYTES,
    MAX_ANALYSIS_JSON_BYTES, MAX_STRING_BYTES,
};

use super::{chunk, share, write, TempFile};

fn analyze_records(records: &[(u64, u32)], reasons: &[&str]) -> Analysis {
    let meta = GsrHeaderMeta {
        total_runs: records.len() as u64,
        seed: i64::MIN,
        result_item_id: "_score_1".into(),
        result_item_name: "积分".into(),
        reasons: reasons.iter().map(|&reason| reason.into()).collect(),
    };
    let path = TempFile::new();
    write(path.path(), &meta, &[chunk(0, records)]);
    analyze_gsr_file(path.path()).unwrap()
}

#[test]
fn percentiles_and_mean_are_exact_near_u64_max() {
    let analysis = analyze_records(&[(0, 0), (u64::MAX - 1, 0), (0, 0), (1, 0)], &["done"]);
    assert_eq!(analysis.values, ["0", "1", "18446744073709551614"]);
    assert_eq!(analysis.cumulative, [0.5, 0.75, 1.0]);
    assert_eq!(analysis.totals.result, "18446744073709551615");
    let stats = analysis.statistic;
    assert_eq!(stats.p5, "0");
    assert_eq!(stats.p25, "0");
    assert_eq!(stats.p50, "0");
    assert_eq!(stats.p75, "4611686018427387904");
    assert_eq!(stats.p95, "15679732462653118872");
    assert_eq!(stats.min, "0");
    assert_eq!(stats.mean, "4611686018427387903");
    assert_eq!(stats.mean_level, 0.75);
    assert_eq!(stats.max, "18446744073709551614");
}

#[test]
fn single_point_distributions_cover_both_u64_boundaries() {
    for value in [0, u64::MAX] {
        let analysis = analyze_records(&[(value, 0)], &["done"]);
        let expected = value.to_string();
        assert_eq!(analysis.cumulative, [1.0]);
        assert_eq!(analysis.values, std::slice::from_ref(&expected));
        let stats = analysis.statistic;
        assert_eq!(
            [
                stats.min, stats.p5, stats.p25, stats.p50, stats.p75, stats.p95, stats.max,
                stats.mean
            ],
            std::array::from_fn(|_| expected.clone())
        );
        assert_eq!(stats.mean_level, 1.0);
    }
}

#[test]
fn reason_shares_rank_remainders_and_break_ties_in_name_order() {
    let analysis = analyze_records(
        &[(0, 3), (0, 1), (0, 0), (0, 3), (0, 1), (0, 0), (0, 3)],
        &["alpha", "café", "unused", "终"],
    );
    assert_eq!(
        analysis.termination_reason,
        [share("alpha", 29), share("café", 28), share("终", 43)]
    );
    assert_eq!(
        analysis
            .termination_reason
            .iter()
            .map(|share| u32::from(share.proportion))
            .sum::<u32>(),
        100
    );
}

#[test]
fn analyze_gsr_file_with_json_matches_expected_compact_json() {
    let meta = GsrHeaderMeta {
        total_runs: 2,
        seed: 42,
        result_item_id: "draw_count".into(),
        result_item_name: "抽数".into(),
        reasons: vec!["done".into()],
    };
    let path = TempFile::new();
    write(path.path(), &meta, &[chunk(0, &[(1, 0), (2, 0)])]);
    let (analysis, json_bytes) = analyze_gsr_file_with_json(path.path()).unwrap();
    assert_eq!(analysis, analyze_gsr_file(path.path()).unwrap());
    assert_eq!(json_bytes, analysis.to_bounded_json_bytes().unwrap());
    assert_eq!(
        std::str::from_utf8(&json_bytes).unwrap(),
        r#"{"result_item":{"id":"draw_count","name":"抽数"},"totals":{"runs":"2","result":"3"},"values":["1","2"],"cumulative":[0.5,1.0],"statistic":{"P5":"1","P25":"1","P50":"1","P75":"1","P95":"1","MIN":"1","MEAN":"1","MEAN_LEVEL":0.5,"MAX":"2"},"termination_reason":[{"reason":"done","proportion":100}]}"#
    );
}

#[test]
fn observed_reasons_stop_analysis_before_reading_remaining_chunks() {
    let meta = long_reason_metadata(12);
    let records: Vec<_> = (0..11).map(|reason_index| (0, reason_index)).collect();
    let path = TempFile::new();
    let summary = write(
        path.path(),
        &meta,
        &[chunk(0, &records), chunk(11, &[(0, 0)])],
    );
    let mut stream = File::open(path.path()).unwrap();
    assert!(matches!(
        analyze_gsr_reader(&mut stream),
        Err(GsrError::AnalysisJsonSizeExceeded {
            limit: MAX_ANALYSIS_JSON_BYTES
        })
    ));
    assert_eq!(
        stream.stream_position().unwrap(),
        summary.file_size - GSR_CHUNK_HEADER_BYTES - GSR_RECORD_BYTES - GSR_TRAILER_BYTES
    );
}

#[test]
fn post_stream_compact_json_enforces_64_mib_limit() {
    // 10 escaped 1 MiB reasons (~60 MiB JSON) plus an escaped 1 MiB result_item
    // name (counted as 1 MiB raw during streaming, ~6 MiB escaped in JSON)
    // passes the streaming lower-bound estimate (~61 MiB) and is caught in the
    // single-pass bounded 64 MiB JSON serialization step with only 10 records.
    let meta = GsrHeaderMeta {
        total_runs: 10,
        seed: 0,
        result_item_id: "score".into(),
        result_item_name: "\0".repeat(MAX_STRING_BYTES),
        reasons: (0..10)
            .map(|index| format!("{index:02}{}", "\0".repeat(MAX_STRING_BYTES - 2)))
            .collect(),
    };
    let records: Vec<_> = (0..10).map(|reason_index| (0, reason_index)).collect();
    let path = TempFile::new();
    let summary = write(path.path(), &meta, &[chunk(0, &records)]);
    let mut stream = File::open(path.path()).unwrap();
    assert!(matches!(
        analyze_gsr_reader_with_json(&mut stream),
        Err(GsrError::AnalysisJsonSizeExceeded {
            limit: MAX_ANALYSIS_JSON_BYTES
        })
    ));
    assert_eq!(stream.stream_position().unwrap(), summary.file_size);
}

#[test]
fn unused_reasons_do_not_count_toward_the_analysis_limit() {
    let meta = long_reason_metadata(11);
    let path = TempFile::new();
    write(path.path(), &meta, &[chunk(0, &[(0, 0); 11])]);
    let analysis = analyze_gsr_file(path.path()).unwrap();
    assert_eq!(analysis.termination_reason, [share(&meta.reasons[0], 100)]);
}

fn long_reason_metadata(total_runs: u64) -> GsrHeaderMeta {
    GsrHeaderMeta {
        total_runs,
        seed: 0,
        result_item_id: "score".into(),
        result_item_name: "积分".into(),
        // Eleven labels escape to about 66 MiB of JSON from 11 MiB of metadata.
        reasons: (0..11)
            .map(|index| format!("{index:02}{}", "\0".repeat(MAX_STRING_BYTES - 2)))
            .collect(),
    }
}
