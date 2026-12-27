use super::*;
use crate::{
    analyze_gsr_file, simulate_to_writer, GsrFileWriter, GsrHeaderMeta, SimulationOptions,
};
use gachasimulate_config::{compile_yaml, read_config_items, read_config_manifest};
use std::{fs, hint::black_box, time::Instant};

fn median(mut times: Vec<f64>) -> f64 {
    times.sort_by(f64::total_cmp);
    times[times.len() / 2]
}

fn batch(plan: &ExecutionPlan<'_>, scratch: &mut Scratch, n: u64) -> f64 {
    let cancel = CancelToken::new();
    let control = Some(RunControl {
        cancel: &cancel,
        stop_at: None,
    });
    let start = Instant::now();
    for i in 0..n {
        black_box(scratch.run(plan, 42, i, control).unwrap());
    }
    start.elapsed().as_secs_f64() * 1000.
}

fn measure(p: &CompiledProgram, plan: &ExecutionPlan<'_>, n: u64, label: &str) {
    let generic = ExecutionPlan::interpreter(p, None);
    let mut scratch = Scratch::new(p);
    for (seed, index) in [(-5, 524), (42, 153)] {
        let expected = super::differential::trace(&generic, &mut scratch, seed, index);
        assert_eq!(
            super::differential::trace(plan, &mut scratch, seed, index),
            expected
        );
    }
    let mut ratios = vec![];
    let mut times = [vec![], vec![]];
    for _ in 0..3 {
        let mut samples = [vec![], vec![]];
        for side in [&generic, plan] {
            batch(side, &mut scratch, n);
        }
        for round in 0..7 {
            for i in [round % 2, 1 - round % 2] {
                samples[i].push(batch([&generic, plan][i], &mut scratch, n));
            }
        }
        let [a, b] = samples.map(median);
        ratios.push(a / b);
        times[0].push(a);
        times[1].push(b);
    }
    let [a, b] = times.map(median);
    println!("{label} {a:.4} {b:.4} {:.3}", median(ratios));
}

fn profile(p: &CompiledProgram) {
    let start = Instant::now();
    for _ in 0..100 {
        black_box(ExecutionPlan::new(black_box(p)));
    }
    let build = start.elapsed().as_secs_f64() * 1e4;
    let mut plan = ExecutionPlan::new(p);
    let groups = match &plan.rules {
        RulePlan::Groups(g) => g.as_slice(),
        _ => &[],
    };
    let stages = matches!(groups, [RuleGroup::Stages(_)]);
    let ordered = groups.iter().any(|g| matches!(g, RuleGroup::Ordered(..)));
    let prefix = matches!(plan.termination, TerminationPlan::Prefix(..));
    let (kind, n) = if stages || prefix {
        ("collection", 384)
    } else if plan.single.is_some() {
        ("single", 48)
    } else if ordered {
        ("ordered", 1536)
    } else if groups.iter().any(|g| matches!(g, RuleGroup::Branch(..)))
        || matches!(plan.termination, TerminationPlan::Branch(_))
    {
        ("jump", 1536)
    } else {
        ("fallback", 1536)
    };
    let mut scratch = Scratch::new(p);
    let generic = ExecutionPlan::interpreter(p, None);
    let mut comparisons = [0; 2];
    let mut steps = 0;
    for i in 0..n {
        let mut run = scratch.start(p, 42, i, None);
        let expected = run.execute(&generic).unwrap();
        let state = (run.steps, run.pool, run.rng, run.scratch.inventory.clone());
        comparisons[0] += run.scratch.comparisons;
        steps += run.steps;
        let mut run = scratch.start(p, 42, i, None);
        assert_eq!(run.execute(&plan).unwrap(), expected);
        assert_eq!(
            (run.steps, run.pool, run.rng, &run.scratch.inventory),
            (state.0, state.1, state.2, &state.3)
        );
        comparisons[1] += run.scratch.comparisons;
    }
    let path = std::env::temp_dir().join(format!("gacha-bench-{}.gsr", std::process::id()));
    let options = SimulationOptions {
        threads: 4,
        total_runs: n * 4,
        seed: 42,
    };
    let start = Instant::now();
    let writer =
        GsrFileWriter::create(&path, &GsrHeaderMeta::from_program(p, &options).unwrap()).unwrap();
    simulate_to_writer(p, &options, &CancelToken::new(), writer, |_| {}).unwrap();
    analyze_gsr_file(&path).unwrap();
    let total = start.elapsed().as_secs_f64() * 1000.;
    fs::remove_file(path).unwrap();
    println!("build_us {build:.3} e2e_ms {total:.3} steps {steps} comparisons {comparisons:?}");
    measure(p, &plan, n, kind);
    if stages && prefix {
        let rules = std::mem::replace(&mut plan.rules, RulePlan::Interpret);
        measure(p, &plan, n, "prefix");
        plan.rules = rules;
        plan.termination = TerminationPlan::Interpret;
        measure(p, &plan, n, "stages");
    } else if ordered {
        plan.termination = TerminationPlan::Interpret;
        measure(p, &plan, n, "ordered_only");
    }
}

#[test]
#[ignore = "local release measurement with external configuration sources"]
fn benchmark_plans() {
    // A single check and an ordinary per-draw rule exercise dispatch
    // without any of the specialized kernels.
    let mut parts = gachasimulate_types::fixtures::deterministic_program().into_parts();
    parts.rules.push(gachasimulate_types::Rule {
        id: "ordinary".into(),
        mode: RuleMode::PerDraw,
        condition: 0,
    });
    parts.condition_nodes[0] = ConditionNode::Check {
        item: 0,
        op: Comparison::Ge,
        value: 1000,
        actions: ActionRange::new(3, 1),
    };
    let p = CompiledProgram::try_from_parts(parts).unwrap();
    measure(&p, &ExecutionPlan::new(&p), 384, "ordinary");
    let root = std::env::var_os("GACHASIMULATE_OFFICIAL_CONFIGS").unwrap();
    let mut dirs = fs::read_dir(root)
        .unwrap()
        .map(|d| d.unwrap().path())
        .filter(|d| d.join("manifest.yaml").is_file())
        .collect::<Vec<_>>();
    dirs.sort();
    assert!(!dirs.is_empty());
    for dir in dirs {
        let read = |name: &str| fs::read_to_string(dir.join(name)).unwrap();
        let m = read("manifest.yaml");
        let c = read("config.yaml");
        let items = read_config_items(&c).unwrap();
        let item = &items
            .iter()
            .find(|i| i.id == "draw_count")
            .unwrap_or(&items[0])
            .id;
        let manifest = read_config_manifest(&m).unwrap();
        for t in manifest.terminations {
            println!("scene {} {}", manifest.id, t.file);
            let p = compile_yaml(&c, &read(&t.file), &m, item).unwrap();
            profile(&p);
        }
    }
}
