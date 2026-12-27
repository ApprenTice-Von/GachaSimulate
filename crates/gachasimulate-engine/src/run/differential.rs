use super::*;
use gachasimulate_types::{fixtures::deterministic_program, Rule};

#[derive(Debug, PartialEq)]
struct Trace {
    result: Result<ResultRecord, String>,
    inventory: Vec<i64>,
    pool: u32,
    rng: RunRng,
    steps: u64,
    reason: Option<u32>,
}

fn trace(plan: &ExecutionPlan<'_>, scratch: &mut Scratch, seed: i64, index: u64) -> Trace {
    let mut run = scratch.start(plan.program, seed, index, None);
    let result = run.execute(plan).map_err(|err| format!("{err:?}"));
    Trace {
        result,
        inventory: run.scratch.inventory.clone(),
        pool: run.pool,
        rng: run.rng,
        steps: run.steps,
        reason: run.stop.then_some(run.reason),
    }
}

fn compare(p: &CompiledProgram, inputs: &[(i64, u64)]) {
    let plan = ExecutionPlan::new(p);
    let reference = ExecutionPlan::interpreter(p, None);
    let mut scratch = Scratch::new(p);
    for &(seed, index) in inputs {
        let expected = trace(&reference, &mut Scratch::new(p), seed, index);
        assert_eq!(
            trace(&plan, &mut scratch, seed, index),
            expected,
            "seed={seed}, run={index}"
        );
    }
}

#[test]
fn reusing_scratch_resets_once_flags_and_preserves_short_circuit_costs() {
    let mut parts = deterministic_program().into_parts();
    parts.actions.push(Action::AddItem { item: 0, amount: 2 });
    parts.condition_nodes.push(ConditionNode::Check {
        item: 0,
        op: Comparison::Ge,
        value: 3,
        actions: ActionRange::new(4, 1),
    });
    parts.rules.push(Rule {
        id: "award".into(),
        mode: RuleMode::Once,
        condition: 1,
    });
    // Both alternatives terminate for the same reason. The random award
    // determines which branch wins and whether the second check is charged.
    parts.pool_entries[0].threshold = 0.5;
    parts.pool_entries.push(gachasimulate_types::PoolEntry {
        threshold: 1.0,
        actions: ActionRange::EMPTY,
    });
    parts.pools[0].entries.count = 2;
    parts.condition_nodes.push(ConditionNode::Check {
        item: 0,
        op: Comparison::Ge,
        value: 2,
        actions: ActionRange::new(3, 1),
    });
    parts.condition_children = vec![0, 2];
    parts.condition_nodes.push(ConditionNode::Logic {
        op: LogicOp::Or,
        children: ActionRange::new(0, 2),
        actions: ActionRange::EMPTY,
    });
    parts.termination_condition = 3;
    let p = CompiledProgram::try_from_parts(parts).unwrap();
    let plan = ExecutionPlan::new(&p);
    assert!(matches!(plan.rules, RulePlan::Groups(_)));
    assert!(matches!(plan.termination, TerminationPlan::Interpret));
    let mut scratch = Scratch::new(&p);
    let inputs = [(0, 0), (-5, 17), (i64::MIN, u64::MAX), (-5, 17)];
    compare(&p, &inputs);
    for ((seed, index), (value, steps)) in inputs.into_iter().zip([(2, 7), (5, 8), (2, 7), (5, 8)])
    {
        let t = trace(&plan, &mut scratch, seed, index);
        assert_eq!(
            t.result.unwrap(),
            ResultRecord {
                value,
                reason_index: 0
            }
        );
        assert_eq!(t.steps, steps);
    }
}

#[test]
fn direct_check_and_error_state_match_original_program() {
    let mut parts = deterministic_program().into_parts();
    let inputs = [(0, 0), (i64::MIN, 37)];
    for action in [
        Action::SetItem { item: 0, amount: 1 },
        Action::SetItem {
            item: 0,
            amount: i64::MAX,
        },
        Action::ReduceItem {
            item: 0,
            amount: 10,
        },
    ] {
        parts.actions[0] = action;
        parts.condition_nodes[0] = ConditionNode::Check {
            item: 0,
            op: Comparison::Le,
            value: 3,
            actions: ActionRange::new(3, 1),
        };
        let p = CompiledProgram::try_from_parts(parts.clone()).unwrap();
        assert!(matches!(
            ExecutionPlan::new(&p).termination,
            TerminationPlan::Check(_)
        ));
        compare(&p, &inputs);
    }
}
