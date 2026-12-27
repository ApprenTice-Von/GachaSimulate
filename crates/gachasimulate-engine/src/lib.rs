//! Single-run simulation execution, ordered batch scheduling, streaming GSR v3
//! result I/O, and Analysis generation.
//!
//! All GSR integers are little-endian. The fixed header holds the magic,
//! version (u32), fixed header size (u32), flags (u32, zero), total runs (u64),
//! seed (i64), reason count (u32), result ID and name byte lengths (two u32s),
//! and reserved space (u32, zero). It is followed by the UTF-8 ID and name and
//! then the reason strings, each prefixed with its byte length (u32).
//!
//! Each chunk starts with its first run index and record count (two u64s),
//! bounded to `1..=MAX_CHUNK_RECORDS` records per chunk so streaming readers
//! and analyzers maintain a strict per-chunk memory bound.
//! Each record contains the inventory value (u64) and reason index (u32).
//! After the declared number of runs, a fixed trailer holds the total result,
//! chunk count and full file size (three u64s). The trailer permits writing
//! the complete stream without seeking back to the header.

mod analyze;
mod format;
mod plan;
mod rng;
mod run;
mod scheduler;

pub use analyze::{
    analyze_gsr_file, analyze_gsr_file_with_json, analyze_gsr_reader, analyze_gsr_reader_with_json,
};
pub use format::{GsrFileWriter, GsrReader};
pub use scheduler::{simulate_to_writer, MAX_THREADS};

pub use gachasimulate_types::{
    Analysis, AnalysisResultItem, AnalysisStatistic, AnalysisTotals, AnalysisValidationError,
    CancelToken, CompiledProgram, GsrError, GsrHeaderMeta, GsrWriteSummary, ResultChunk,
    ResultChunkWriter, ResultRecord, SimulationError, SimulationOptions, SimulationProgress,
    TerminationReasonShare, GSR_CHUNK_HEADER_BYTES, GSR_HEADER_BYTES, GSR_MAGIC, GSR_RECORD_BYTES,
    GSR_TRAILER_BYTES, GSR_VERSION, MAX_ANALYSIS_JSON_BYTES, MAX_CHUNK_RECORDS, MAX_FRAME_DEPTH,
    MAX_GSR_FILE_BYTES, MAX_GSR_METADATA_BYTES, MAX_REASONS, MAX_RUNS, MAX_RUN_STEPS,
    MAX_STRING_BYTES,
};

/// Returns the selected item's final inventory and the termination reason
/// index for the given global seed and zero-based run index.
pub fn run_single_deterministic(
    program: &CompiledProgram,
    seed: i64,
    run_index: u64,
) -> Result<ResultRecord, SimulationError> {
    let plan = plan::ExecutionPlan::new(program);
    run::Scratch::new(program).run(&plan, seed, run_index, None)
}
