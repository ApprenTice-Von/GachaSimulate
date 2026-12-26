use std::{
    cmp::Reverse,
    collections::{hash_map::Entry, HashMap},
    io::{self, Read},
    path::Path,
};

use crate::{
    Analysis, AnalysisResultItem, AnalysisStatistic, AnalysisTotals, AnalysisValidationError,
    GsrError, GsrReader, TerminationReasonShare, MAX_ANALYSIS_JSON_BYTES,
};

// Empty distribution and reason arrays, placeholders for ID/name/run count,
// and the shortest possible content for the remaining fields.
const MIN_JSON: &str = concat!(
    r#"{"result_item":{"id":"","name":""},"totals":{"runs":"","result":"0"},"values":[],"cumulative":[],"#,
    r#""statistic":{"P5":"0","P25":"0","P50":"0","P75":"0","P95":"0","MIN":"0","MEAN":"0","MEAN_LEVEL":0,"MAX":"0"},"#,
    r#""termination_reason":[]}"#,
);

pub fn analyze_gsr_file(path: impl AsRef<Path>) -> Result<Analysis, GsrError> {
    analyze_with_json(GsrReader::open(path)?).map(|(analysis, _)| analysis)
}

pub fn analyze_gsr_reader<R: Read>(reader: R) -> Result<Analysis, GsrError> {
    analyze_with_json(GsrReader::new(reader)?).map(|(analysis, _)| analysis)
}

pub fn analyze_gsr_file_with_json(path: impl AsRef<Path>) -> Result<(Analysis, Vec<u8>), GsrError> {
    analyze_with_json(GsrReader::open(path)?)
}

pub fn analyze_gsr_reader_with_json<R: Read>(reader: R) -> Result<(Analysis, Vec<u8>), GsrError> {
    analyze_with_json(GsrReader::new(reader)?)
}

fn analyze_with_json<R: Read>(reader: GsrReader<R>) -> Result<(Analysis, Vec<u8>), GsrError> {
    analyze_with_json_limit(reader, MAX_ANALYSIS_JSON_BYTES)
}

fn analyze_with_json_limit<R: Read>(
    mut reader: GsrReader<R>,
    max_json_bytes: usize,
) -> Result<(Analysis, Vec<u8>), GsrError> {
    let mut frequencies = HashMap::new();
    let meta = reader.metadata();
    let runs = meta.total_runs;
    let mut reason_counts = vec![0; meta.reasons.len()];
    let mut has_observed_reason = false;
    // Escaping a UTF-8 string can only increase its encoded byte length.
    let mut minimum_json_bytes = MIN_JSON.len()
        + meta.result_item_id.len()
        + meta.result_item_name.len()
        + decimal_digits(runs);

    while let Some(chunk) = reader.next_chunk()? {
        for record in chunk.records {
            let reason_index = record.reason_index as usize;
            if reason_counts[reason_index] == 0 {
                // Each proportion needs at least one digit.
                minimum_json_bytes += usize::from(has_observed_reason)
                    + r#"{"reason":"#.len()
                    + json_string_byte_len(&reader.metadata().reasons[reason_index])
                    + r#","proportion":0}"#.len();
                check_analysis_json_size(minimum_json_bytes, max_json_bytes)?;
                has_observed_reason = true;
            }
            reason_counts[reason_index] += 1;
            let is_first_value = frequencies.is_empty();
            match frequencies.entry(record.value) {
                Entry::Occupied(mut entry) => *entry.get_mut() += 1,
                Entry::Vacant(entry) => {
                    // Each value needs two quotes around its digits. The first
                    // cumulative probability can be `1` (1 byte); every
                    // additional distinct value guarantees another nonfinal
                    // probability strictly in (0, 1) (at least 3 bytes, e.g.
                    // `0.1`) plus two commas (one in values, one in cumulative).
                    let overhead = if is_first_value { 3 } else { 7 };
                    minimum_json_bytes += decimal_digits(record.value) + overhead;
                    check_analysis_json_size(minimum_json_bytes, max_json_bytes)?;
                    entry.insert(1);
                }
            }
        }
    }

    let total_result = reader.total_result();
    let meta = reader.into_metadata();
    let mean = total_result / runs;
    let mut sorted: Vec<(u64, u64)> = frequencies.into_iter().collect();
    sorted.sort_unstable_by_key(|&(value, _)| value);
    let mut values = Vec::with_capacity(sorted.len());
    let mut cumulative = Vec::with_capacity(sorted.len());
    let mut cumulative_count = 0;
    let mut mean_count = 0;
    for (value, count) in &mut sorted {
        cumulative_count += *count;
        *count = cumulative_count;
        if *value <= mean {
            mean_count = cumulative_count;
        }
        values.push(value.to_string());
        cumulative.push(level(cumulative_count, runs));
    }
    *cumulative.last_mut().unwrap() = 1.0;
    let analysis = Analysis {
        result_item: AnalysisResultItem {
            id: meta.result_item_id,
            name: meta.result_item_name,
        },
        totals: AnalysisTotals {
            runs: runs.to_string(),
            result: total_result.to_string(),
        },
        values,
        cumulative,
        statistic: AnalysisStatistic {
            p5: percentile(&sorted, runs, 5).to_string(),
            p25: percentile(&sorted, runs, 25).to_string(),
            p50: percentile(&sorted, runs, 50).to_string(),
            p75: percentile(&sorted, runs, 75).to_string(),
            p95: percentile(&sorted, runs, 95).to_string(),
            min: sorted.first().unwrap().0.to_string(),
            mean: mean.to_string(),
            mean_level: level(mean_count, runs),
            max: sorted.last().unwrap().0.to_string(),
        },
        termination_reason: reason_shares(meta.reasons, reason_counts, runs),
    };
    // `Analysis` is constructed directly from validated GSR metadata and
    // self-sorted counts, so skip `validate_semantics()` and enforce the exact
    // compact JSON size limit in a single serialization pass.
    let json_bytes = analysis
        .to_bounded_json_bytes()
        .map_err(|error| match error {
            AnalysisValidationError::JsonSizeExceeded { limit } => {
                GsrError::AnalysisJsonSizeExceeded { limit }
            }
            error => GsrError::Io(io::Error::new(io::ErrorKind::InvalidData, error)),
        })?;
    check_analysis_json_size(json_bytes.len(), max_json_bytes)?;
    Ok((analysis, json_bytes))
}

fn check_analysis_json_size(bytes: usize, max_json_bytes: usize) -> Result<(), GsrError> {
    if bytes > max_json_bytes {
        return Err(GsrError::AnalysisJsonSizeExceeded {
            limit: max_json_bytes,
        });
    }
    Ok(())
}

fn json_string_byte_len(value: &str) -> usize {
    2 + value
        .bytes()
        .map(|byte| match byte {
            b'"' | b'\\' | 0x08 | b'\t' | b'\n' | 0x0c | b'\r' => 2,
            0x00..=0x1f => 6,
            _ => 1,
        })
        .sum::<usize>()
}

fn decimal_digits(value: u64) -> usize {
    value.checked_ilog10().unwrap_or(0) as usize + 1
}

fn level(count: u64, runs: u64) -> f64 {
    count as f64 / runs as f64
}

fn percentile(cumulative_counts: &[(u64, u64)], runs: u64, p: u128) -> u64 {
    let numerator = u128::from(runs - 1) * p;
    let lower_index = (numerator / 100) as u64;
    let upper_index = (lower_index + 1).min(runs - 1);
    let value_at = |index| {
        let position = cumulative_counts.partition_point(|&(_, count)| count <= index);
        cumulative_counts[position].0
    };
    let lower = value_at(lower_index);
    let upper = value_at(upper_index);
    lower + (u128::from(upper - lower) * (numerator % 100) / 100) as u64
}

fn reason_shares(reasons: Vec<String>, counts: Vec<u64>, runs: u64) -> Vec<TerminationReasonShare> {
    let mut shares = Vec::new();
    let mut remainders = Vec::new();
    let mut points_left = 100;
    for (reason, count) in reasons
        .into_iter()
        .zip(counts)
        .filter(|&(_, count)| count > 0)
    {
        let product = u128::from(count) * 100;
        let proportion = (product / u128::from(runs)) as u8;
        let remainder = (product % u128::from(runs)) as u64;
        remainders.push((Reverse(remainder), shares.len()));
        points_left -= proportion;
        shares.push(TerminationReasonShare { reason, proportion });
    }
    // Share indices are in ascending reason name order.
    remainders.sort_unstable();
    for (_, index) in remainders.into_iter().take(usize::from(points_left)) {
        shares[index].proportion += 1;
    }
    shares
}

#[cfg(test)]
mod tests {
    use std::ops::Range;

    use crate::{GSR_CHUNK_HEADER_BYTES, GSR_HEADER_BYTES, GSR_RECORD_BYTES, GSR_TRAILER_BYTES};

    use super::*;

    const LARGE_TOTAL: &[u8] = include_bytes!("../fixtures/large-total-9007199254740993.gsr");
    const PREFIX_BYTES: usize =
        GSR_HEADER_BYTES as usize + "score".len() + "积分".len() + 4 + "done".len();

    /// Produces a finite GSR of consecutive distinct values (with an optional
    /// duplicate tail) using constant memory.
    struct GeneratedGsr {
        header: [u8; PREFIX_BYTES],
        header_read: usize,
        runs: u64,
        distinct_prefix: u64,
        first_value: u64,
        next_run: u64,
        chunk_end: u64,
        chunks_emitted: u64,
        trailer_emitted: bool,
        eof_checked: bool,
        bytes_read: u64,
        section: [u8; GSR_TRAILER_BYTES as usize],
        pending: Range<usize>,
    }

    impl GeneratedGsr {
        const CHUNK_RECORDS: u64 = 64;
        const FIRST_VALUE: u64 = 1_000_000_000_000;

        fn new(runs: u64) -> Self {
            Self::with_distinct_prefix(runs, runs, Self::FIRST_VALUE)
        }

        fn with_distinct_prefix(runs: u64, distinct_prefix: u64, first_value: u64) -> Self {
            let mut header: [u8; PREFIX_BYTES] = LARGE_TOTAL[..PREFIX_BYTES].try_into().unwrap();
            header[16..24].copy_from_slice(&runs.to_le_bytes());
            Self {
                header,
                header_read: 0,
                runs,
                distinct_prefix: distinct_prefix.min(runs),
                first_value,
                next_run: 0,
                chunk_end: 0,
                chunks_emitted: 0,
                trailer_emitted: false,
                eof_checked: false,
                bytes_read: 0,
                section: [0; GSR_TRAILER_BYTES as usize],
                pending: 0..0,
            }
        }

        fn file_size(&self) -> u64 {
            PREFIX_BYTES as u64
                + self.runs.div_ceil(Self::CHUNK_RECORDS) * GSR_CHUNK_HEADER_BYTES
                + self.runs * GSR_RECORD_BYTES
                + GSR_TRAILER_BYTES
        }

        fn emit_section(&mut self) {
            let len = if self.next_run < self.runs {
                if self.next_run == self.chunk_end {
                    let count = Self::CHUNK_RECORDS.min(self.runs - self.next_run);
                    self.section[..8].copy_from_slice(&self.next_run.to_le_bytes());
                    self.section[8..16].copy_from_slice(&count.to_le_bytes());
                    self.chunk_end += count;
                    self.chunks_emitted += 1;
                    GSR_CHUNK_HEADER_BYTES
                } else {
                    let value = if self.next_run < self.distinct_prefix {
                        self.first_value + self.next_run
                    } else {
                        self.first_value
                    };
                    self.section[..8].copy_from_slice(&value.to_le_bytes());
                    self.section[8..12].copy_from_slice(&0u32.to_le_bytes());
                    self.next_run += 1;
                    GSR_RECORD_BYTES
                }
            } else if !self.trailer_emitted {
                let distinct = self.distinct_prefix;
                let tail = self.runs - distinct;
                let total = distinct * self.first_value
                    + distinct * (distinct.saturating_sub(1)) / 2
                    + tail * self.first_value;
                let file_size = self.file_size();
                self.section[..8].copy_from_slice(&total.to_le_bytes());
                self.section[8..16].copy_from_slice(&self.chunks_emitted.to_le_bytes());
                self.section[16..24].copy_from_slice(&file_size.to_le_bytes());
                self.trailer_emitted = true;
                GSR_TRAILER_BYTES
            } else {
                self.eof_checked = true;
                0
            };
            self.pending = 0..len as usize;
        }
    }

    impl Read for GeneratedGsr {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if buffer.is_empty() {
                return Ok(0);
            }
            let read = if self.header_read < self.header.len() {
                let read = (&self.header[self.header_read..]).read(buffer)?;
                self.header_read += read;
                read
            } else {
                if self.pending.is_empty() {
                    self.emit_section();
                }
                let read = (&self.section[self.pending.clone()]).read(buffer)?;
                self.pending.start += read;
                read
            };
            self.bytes_read += read as u64;
            Ok(read)
        }
    }

    #[test]
    fn high_cardinality_stops_before_reading_remaining_chunks_with_small_limit() {
        const LIMIT: usize = 4_096;
        let mut stream = GeneratedGsr::new(1_000);
        let reader = GsrReader::new(&mut stream).unwrap();
        assert!(matches!(
            analyze_with_json_limit(reader, LIMIT),
            Err(GsrError::AnalysisJsonSizeExceeded { limit: LIMIT })
        ));
        assert!(stream.next_run < stream.runs);
        assert!(stream.chunks_emitted < stream.runs.div_ceil(GeneratedGsr::CHUNK_RECORDS));
        assert!(stream.bytes_read < stream.file_size());
        assert!(!stream.trailer_emitted);
    }

    #[test]
    fn duplicate_tail_after_distinct_ten_digit_values_stops_before_tail_with_small_limit() {
        const LIMIT: usize = 4_096;
        // 320 distinct 10-digit values already guarantee > 4 KiB compact JSON once
        // nonfinal cumulative probabilities (>= 3 bytes each) are counted.
        let mut stream = GeneratedGsr::with_distinct_prefix(1_000, 320, 1_000_000_000);
        let reader = GsrReader::new(&mut stream).unwrap();
        assert!(matches!(
            analyze_with_json_limit(reader, LIMIT),
            Err(GsrError::AnalysisJsonSizeExceeded { limit: LIMIT })
        ));
        assert!(
            stream.next_run <= 320,
            "read into duplicate tail: next_run={}",
            stream.next_run
        );
        assert!(!stream.trailer_emitted);
    }

    #[test]
    fn accepts_near_limit_and_rejects_post_stream_compact_json_over_small_limit() {
        // Measure the exact compact JSON size for 120 distinct 13-digit values.
        let mut baseline = GeneratedGsr::new(120);
        let (analysis, json_bytes) =
            analyze_with_json_limit(GsrReader::new(&mut baseline).unwrap(), usize::MAX).unwrap();
        assert_eq!(analysis.values.len(), 120);
        assert_eq!(baseline.bytes_read, baseline.file_size());
        assert!(baseline.trailer_emitted);
        assert!(baseline.eof_checked);

        // Accepting at the exact compact JSON byte size succeeds after reading EOF.
        let exact_limit = json_bytes.len();
        let mut exact_stream = GeneratedGsr::new(120);
        let (_, exact_json) =
            analyze_with_json_limit(GsrReader::new(&mut exact_stream).unwrap(), exact_limit)
                .unwrap();
        assert_eq!(exact_json.len(), exact_limit);
        assert!(exact_stream.eof_checked);

        // Tightening the limit by 1 byte still passes the streaming lower-bound
        // estimate (~2.7 KiB vs ~4.3 KiB actual JSON) and is caught post-stream.
        let tight_limit = exact_limit - 1;
        let mut tight_stream = GeneratedGsr::new(120);
        assert!(matches!(
            analyze_with_json_limit(GsrReader::new(&mut tight_stream).unwrap(), tight_limit),
            Err(GsrError::AnalysisJsonSizeExceeded { limit }) if limit == tight_limit
        ));
        assert!(tight_stream.eof_checked);
    }
}
