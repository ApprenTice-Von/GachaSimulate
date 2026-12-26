use gachasimulate_engine::{
    run_single_deterministic, simulate_to_writer, CancelToken, ResultChunkWriter, SimulationError,
    SimulationOptions, SimulationProgress, MAX_RUNS,
};
use gachasimulate_types::{
    fixtures::{deterministic_program, MemoryChunkWriter},
    Action, ActionRange, Comparison, CompiledProgram, ConditionNode, GsrError, GsrHeaderMeta,
    GsrWriteSummary, LogicOp, PoolEntry, ResultChunk, ResultRecord, Rule, RuleMode,
};

fn options() -> SimulationOptions {
    SimulationOptions {
        total_runs: 19,
        seed: -5,
        threads: 4,
    }
}

fn random_program() -> CompiledProgram {
    let mut parts = deterministic_program().into_parts();
    parts.initial = ActionRange::EMPTY;
    parts.reasons.push("other".into());
    parts.actions.extend([
        Action::AddItem { item: 0, amount: 4 },
        Action::AddItem { item: 0, amount: 2 },
        Action::Terminate { reason: 1 },
    ]);
    parts.pool_entries[0].threshold = 0.5;
    parts.pool_entries.push(PoolEntry {
        threshold: 1.0,
        actions: ActionRange::new(4, 1),
    });
    parts.pools[0].entries.count = 2;
    parts.condition_nodes = vec![
        ConditionNode::Check {
            item: 0,
            op: Comparison::Eq,
            value: 8,
            actions: ActionRange::new(3, 1),
        },
        ConditionNode::Check {
            item: 0,
            op: Comparison::Gt,
            value: 8,
            actions: ActionRange::new(6, 1),
        },
        ConditionNode::Logic {
            op: LogicOp::Or,
            children: ActionRange::new(0, 2),
            actions: ActionRange::EMPTY,
        },
        ConditionNode::Check {
            item: 0,
            op: Comparison::Ge,
            value: 1,
            actions: ActionRange::new(5, 1),
        },
    ];
    parts.condition_children = vec![0, 1];
    parts.termination_condition = 2;
    parts.rules.push(Rule {
        id: "bonus".into(),
        mode: RuleMode::Once,
        condition: 3,
    });
    CompiledProgram::try_from_parts(parts).unwrap()
}

fn collect_batch(
    program: &CompiledProgram,
    options: &SimulationOptions,
    expected_chunk_size: u64,
) -> Vec<ResultRecord> {
    let meta = GsrHeaderMeta::from_program(program, options).unwrap();
    let mut chunks = Vec::new();
    let writer = MemoryChunkWriter::new(&meta, &mut chunks);
    let mut progress = Vec::new();
    let summary = simulate_to_writer(program, options, &CancelToken::new(), writer, |update| {
        progress.push(update);
    })
    .unwrap();
    assert_eq!(summary.total_runs, options.total_runs);
    assert_eq!(
        summary.chunks_written,
        options.total_runs.div_ceil(expected_chunk_size)
    );
    assert_eq!(progress.len() as u64, summary.chunks_written);
    assert_eq!(chunks.len(), progress.len());

    let mut all_records = Vec::new();
    for (chunk, update) in chunks.into_iter().zip(progress) {
        assert_eq!(chunk.start_run, all_records.len() as u64);
        assert_eq!(
            chunk.records.len() as u64,
            expected_chunk_size.min(options.total_runs - chunk.start_run)
        );
        all_records.extend(chunk.records);
        assert_eq!(
            update,
            SimulationProgress {
                completed_runs: all_records.len() as u64,
                total_runs: options.total_runs,
            }
        );
    }
    assert_eq!(
        summary.total_result,
        all_records.iter().map(|record| record.value).sum::<u64>()
    );
    all_records
}

#[test]
fn records_are_ordered_and_thread_invariant() {
    let program = random_program();
    let mut options = options();
    let expected: Vec<_> = (0..257)
        .map(|index| run_single_deterministic(&program, options.seed, index).unwrap())
        .collect();
    assert!(expected.iter().any(|record| record.reason_index == 0));
    assert!(expected.iter().any(|record| record.reason_index == 1));

    for threads in [1, 4, 8] {
        options.threads = threads;
        options.total_runs = 113;
        let expected_chunk_113 = if threads == 1 {
            113
        } else {
            113u64.div_ceil((threads as u64) * 2)
        };
        assert_eq!(
            collect_batch(&program, &options, expected_chunk_113),
            expected[..113]
        );
        options.total_runs = 257;
        let expected_chunk_257 = if threads == 1 {
            257
        } else {
            257u64.div_ceil((threads as u64) * 2)
        };
        assert_eq!(
            collect_batch(&program, &options, expected_chunk_257),
            expected
        );
    }
}

#[test]
fn default_parallel_chunks_report_intermediate_progress() {
    let program = deterministic_program();
    let options = SimulationOptions {
        total_runs: 10_000,
        threads: 16,
        ..options()
    };
    // The helper checks every progress update, including the first at 313 runs.
    assert_eq!(collect_batch(&program, &options, 313).len(), 10_000);
}

#[test]
fn default_chunks_and_max_threads() {
    let program = deterministic_program();
    let mut options = options();
    options.threads = gachasimulate_engine::MAX_THREADS;
    assert_eq!(
        collect_batch(&program, &options, 1).len() as u64,
        options.total_runs
    );
    options.threads = usize::MAX;
    assert!(matches!(
        simulate_rejected(
            &program,
            &options,
            &CancelToken::new(),
            GsrHeaderMeta::from_program(&program, &options).unwrap(),
        ),
        SimulationError::InvalidOptions { .. }
    ));
}

#[derive(Default)]
struct WriterCalls {
    starts: Vec<u64>,
    finished: bool,
}

struct ObservedWriter<'a> {
    meta: GsrHeaderMeta,
    calls: &'a mut WriterCalls,
}

impl ResultChunkWriter for ObservedWriter<'_> {
    fn metadata(&self) -> &GsrHeaderMeta {
        &self.meta
    }

    fn write_chunk(&mut self, chunk: &ResultChunk) -> Result<(), GsrError> {
        self.calls.starts.push(chunk.start_run);
        Ok(())
    }

    fn finish(self) -> Result<GsrWriteSummary, GsrError> {
        self.calls.finished = true;
        Ok(GsrWriteSummary {
            total_runs: self.meta.total_runs,
            total_result: 0,
            chunks_written: self.calls.starts.len() as u64,
            file_size: 0,
        })
    }
}

fn simulate_rejected(
    program: &CompiledProgram,
    options: &SimulationOptions,
    cancel: &CancelToken,
    meta: GsrHeaderMeta,
) -> SimulationError {
    let mut calls = WriterCalls::default();
    let writer = ObservedWriter {
        meta,
        calls: &mut calls,
    };
    let error = simulate_to_writer(program, options, cancel, writer, |_| {
        panic!("unexpected progress");
    })
    .unwrap_err();
    assert!(calls.starts.is_empty());
    assert!(!calls.finished);
    error
}

#[test]
fn validates_options_and_metadata_before_processing() {
    let program = deterministic_program();
    let options = options();
    let meta = GsrHeaderMeta::from_program(&program, &options).unwrap();
    let cancel = CancelToken::new();
    for invalid in [
        SimulationOptions {
            total_runs: 0,
            ..options.clone()
        },
        SimulationOptions {
            total_runs: MAX_RUNS + 1,
            ..options.clone()
        },
        SimulationOptions {
            threads: 0,
            ..options.clone()
        },
    ] {
        assert!(matches!(
            simulate_rejected(&program, &invalid, &cancel, meta.clone()),
            SimulationError::InvalidOptions { .. }
        ));
    }

    let mut invalid_parts = program.clone().into_parts();
    invalid_parts.pool_entries[0].actions = ActionRange::new(u32::MAX, 1);
    assert!(CompiledProgram::try_from_parts(invalid_parts).is_err());

    let mut runtime_error_parts = program.into_parts();
    runtime_error_parts.actions[1] = Action::AddItem {
        item: 0,
        amount: i64::MAX,
    };
    let runtime_error_program = CompiledProgram::try_from_parts(runtime_error_parts).unwrap();
    for mismatch in [
        GsrHeaderMeta {
            total_runs: 20,
            ..meta.clone()
        },
        GsrHeaderMeta {
            seed: 5,
            ..meta.clone()
        },
        GsrHeaderMeta {
            result_item_id: "other".into(),
            ..meta.clone()
        },
        GsrHeaderMeta {
            result_item_name: "other".into(),
            ..meta.clone()
        },
        GsrHeaderMeta {
            reasons: vec!["other".into()],
            ..meta.clone()
        },
    ] {
        assert!(matches!(
            simulate_rejected(&runtime_error_program, &options, &cancel, mismatch),
            SimulationError::HeaderMismatch
        ));
    }
}

#[test]
fn pre_cancelled_batch_has_no_writer_calls() {
    let program = deterministic_program();
    for threads in [1, 4] {
        let options = SimulationOptions {
            threads,
            ..options()
        };
        let meta = GsrHeaderMeta::from_program(&program, &options).unwrap();
        let cancel = CancelToken::new();
        cancel.cancel();
        assert!(matches!(
            simulate_rejected(&program, &options, &cancel, meta),
            SimulationError::Cancelled
        ));
    }
}
