use super::*;
use gachasimulate_types::{fixtures::deterministic_program, Rule};

#[derive(Debug, PartialEq)]
pub(super) struct Trace {
    result: Result<ResultRecord, String>,
    inventory: Vec<i64>,
    pool: u32,
    rng: RunRng,
    steps: u64,
    reason: Option<u32>,
}

pub(super) fn trace(
    plan: &ExecutionPlan<'_>,
    scratch: &mut Scratch,
    seed: i64,
    index: u64,
) -> Trace {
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
    assert!(matches!(plan.termination, TerminationPlan::Branch(_)));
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

use super::program::*;
use gachasimulate_types::{Action::*, CompiledProgramParts, ItemResolve, PoolEntry};
const INPUTS: &[(i64, u64)] = &[(0, 0), (42, 153), (-5, 524), (i64::MIN, u64::MAX)];
const STOP: Action = Terminate { reason: 0 };

fn once(p: &mut CompiledProgramParts, item: u32, value: i64, reward: Action) {
    let condition = check(p, item, Comparison::Ge, value, &[reward]);
    p.rules.push(Rule {
        id: format!("r{}", p.rules.len()),
        condition,
        mode: RuleMode::Once,
    });
}

fn assert_fewer(p: &CompiledProgram) {
    compare(p, INPUTS);
    let mut scratch = Scratch::new(p);
    let a = trace(&ExecutionPlan::interpreter(p, None), &mut scratch, 42, 153);
    let count = scratch.comparisons;
    assert_eq!(trace(&ExecutionPlan::new(p), &mut scratch, 42, 153), a);
    assert!(scratch.comparisons < count);
}

fn collection() -> CompiledProgramParts {
    let mut p = empty_program();
    let b = item(&mut p, "b");
    let c = item(&mut p, "c");
    p.initial = actions(&mut p, &[Change { pool: 0 }]);
    p.pool_entries[0].actions = actions(&mut p, &[AddItem { item: 0, amount: 1 }]);
    pool(&mut p, "second", &[AddItem { item: b, amount: 1 }]);
    pool(&mut p, "third", &[AddItem { item: c, amount: 1 }]);
    once(&mut p, 0, 2, Change { pool: 1 });
    once(&mut p, b, 2, Change { pool: 2 });
    let [x, y, z] = [0, b, c].map(|i| check(&mut p, i, Comparison::Ge, 2, &[]));
    let yz = logic(&mut p, LogicOp::And, &[y, z], &[]);
    p.termination_condition = logic(&mut p, LogicOp::And, &[x, yz], &[STOP]);
    p
}

#[test]
fn independent_stage_and_prefix_proofs() {
    let parts = collection();
    let p = build(&parts);
    let mut plan = ExecutionPlan::new(&p);
    let TerminationPlan::Prefix(ref leaves, _) = plan.termination else {
        panic!()
    };
    assert_eq!(leaves.iter().map(|l| l.cost).collect::<Vec<_>>(), [2, 4, 5]);
    assert!(matches!(&plan.rules, RulePlan::Groups(g) if matches!(g[..], [RuleGroup::Stages(_)])));
    assert_fewer(&p);
    let mut scratch = Scratch::new(&p);
    let expected = trace(&ExecutionPlan::interpreter(&p, None), &mut scratch, 0, 0);
    assert_eq!(scratch.comparisons, 6 + 1 + 2 + 2 + 3 + 3 + 3);
    assert_eq!(trace(&plan, &mut scratch, 0, 0), expected);
    // Six rule tests and one less on the first miss. Each AND leaf
    // succeeds once and each nonfinal round has one failed leaf.
    assert_eq!(scratch.comparisons, 5 + 3 + 5);
    // initial, six gains, two changes, six once checks, six ANDs, stop
    assert_eq!(expected.steps, 1 + 6 + 2 + 6 + 2 + 4 + 4 + 5 + 5 + 5 + 1);
    let rules = std::mem::replace(&mut plan.rules, RulePlan::Interpret);
    assert_eq!(trace(&plan, &mut scratch, 0, 0), expected);
    plan.rules = rules;
    plan.termination = TerminationPlan::Interpret;
    assert_eq!(trace(&plan, &mut scratch, 0, 0), expected);
    for a in [
        AddItem { item: 1, amount: 1 },
        Draw { pool: 1 },
        Change { pool: 2 },
    ] {
        let mut q = parts.clone();
        q.every_draw = actions(&mut q, &[a]);
        no_stages(&q);
    }
    let mut q = parts.clone();
    q.rules[0].condition = check(&mut q, 0, Comparison::Ge, 0, &[Change { pool: 1 }]);
    no_stages(&q);
    for a in [
        SetItem { item: 0, amount: 0 },
        ReduceItem { item: 0, amount: 1 },
    ] {
        let mut q = parts.clone();
        q.initial = actions(&mut q, &[a]);
        no_prefix(&q);
    }
    let mut q = parts.clone();
    q.item_resolves[0] = Some(ItemResolve {
        retain: 2,
        reduce_per_batch: 1,
        actions: actions(&mut q, &[ReduceItem { item: 0, amount: 1 }]),
    });
    no_prefix(&q);
    let mut q = parts.clone();
    let child = check(&mut q, 0, Comparison::Ge, 1, &[STOP]);
    q.termination_condition = logic(&mut q, LogicOp::And, &[child], &[STOP]);
    no_prefix(&q);
    assert!(matches!(
        ExecutionPlan::new(&build(&q)).termination,
        TerminationPlan::Interpret
    ));
    compare(&build(&q), INPUTS);
}

fn no_stages(q: &CompiledProgramParts) {
    assert!(
        matches!(ExecutionPlan::new(&build(q)).rules, RulePlan::Groups(g) if !g.iter().any(|r|matches!(r, RuleGroup::Stages(_))))
    );
}
fn no_prefix(q: &CompiledProgramParts) {
    assert!(!matches!(
        ExecutionPlan::new(&build(q)).termination,
        TerminationPlan::Prefix(..)
    ));
}

fn single() -> CompiledProgramParts {
    let mut p = empty_program();
    let counter = item(&mut p, "count");
    let b = item(&mut p, "b");
    let c = item(&mut p, "c");
    let other = item(&mut p, "other");
    p.initial = actions(&mut p, &[Change { pool: 0 }]);
    p.every_draw = actions(
        &mut p,
        &[AddItem {
            item: counter,
            amount: 1,
        }],
    );
    p.pool_entries.clear();
    for (item, threshold) in [(0, f64::from_bits(1)), (other, 0.5), (b, 0.75), (c, 1.)] {
        let actions = actions(&mut p, &[AddItem { item, amount: 1 }]);
        p.pool_entries.push(PoolEntry { threshold, actions });
    }
    p.pools[0].entries.count = 4;
    let [x, y, z] = [0, b, c].map(|i| check(&mut p, i, Comparison::Ge, 3, &[STOP]));
    let yz = logic(&mut p, LogicOp::Or, &[y, z], &[]);
    p.termination_condition = logic(&mut p, LogicOp::Or, &[x, yz], &[]);
    p
}

#[test]
fn single_pool_binds_only_safe_distinct_targets() {
    let parts = single();
    let p = build(&parts);
    let plan = ExecutionPlan::new(&p).single.unwrap();
    assert_eq!(plan.miss, 5);
    assert_eq!(
        plan.awards
            .iter()
            .map(|a| a.target.map(|t| t.cost))
            .collect::<Vec<_>>(),
        [Some(2), None, Some(4), Some(5)]
    );
    assert_fewer(&p);
    for (item, value) in [(0, 0), (1, 1), (2, 1)] {
        let mut q = parts.clone();
        let a = check(&mut q, item, Comparison::Ge, value, &[STOP]);
        let b = check(&mut q, 2, Comparison::Ge, 2, &[STOP]);
        q.termination_condition = logic(&mut q, LogicOp::Or, &[a, b], &[]);
        assert!(ExecutionPlan::new(&build(&q)).single.is_none());
        compare(&build(&q), INPUTS);
    }
    for writes in [
        vec![AddItem {
            item: 0,
            amount: i64::MAX,
        }],
        vec![
            AddItem { item: 0, amount: 1 },
            AddItem { item: 2, amount: 1 },
        ],
        vec![AddItem { item: 1, amount: 1 }],
    ] {
        let mut q = parts.clone();
        q.pool_entries[1].actions = actions(&mut q, &writes);
        assert!(ExecutionPlan::new(&build(&q)).single.is_none());
        compare(&build(&q), INPUTS);
    }
}

#[test]
fn ordered_rewards_recheck_after_each_action_and_stop_immediately() {
    for reward in [
        AddItem { item: 0, amount: 5 },
        SetItem { item: 0, amount: 0 },
        STOP,
    ] {
        let mut p = empty_program();
        p.every_draw = actions(&mut p, &[AddItem { item: 0, amount: 1 }]);
        once(&mut p, 0, 3, reward);
        once(&mut p, 0, 4, AddItem { item: 0, amount: 1 });
        once(&mut p, 0, 4, STOP);
        let compiled = build(&p);
        assert!(
            matches!(ExecutionPlan::new(&compiled).rules, RulePlan::Groups(g) if matches!(g[..], [RuleGroup::Ordered(0,_)]))
        );
        assert_fewer(&compiled);
        let t = trace(
            &ExecutionPlan::new(&compiled),
            &mut Scratch::new(&compiled),
            0,
            0,
        );
        assert_eq!(
            t.inventory[0],
            match reward {
                AddItem { .. } => 9,
                SetItem { .. } => 5,
                _ => 3,
            }
        );
    }
    for interleaved in [false, true] {
        let mut p = empty_program();
        p.every_draw = actions(&mut p, &[AddItem { item: 0, amount: 1 }]);
        once(&mut p, 0, 10, STOP);
        if interleaved {
            once(
                &mut p,
                0,
                1,
                AddItem {
                    item: 0,
                    amount: 10,
                },
            );
            p.rules[1].mode = RuleMode::PerDraw;
        }
        once(&mut p, 0, 2, STOP);
        let compiled = build(&p);
        assert!(
            matches!(ExecutionPlan::new(&compiled).rules, RulePlan::Groups(g) if g.iter().all(|r|matches!(r, RuleGroup::Original(_))))
        );
        compare(&compiled, INPUTS);
    }
}

#[test]
fn branch_rolls_back_rejected_actions_and_honors_first_match_and_pity() {
    let mut p = empty_program();
    let pity = item(&mut p, "pity");
    p.every_draw = actions(
        &mut p,
        &[AddItem {
            item: pity,
            amount: 1,
        }],
    );
    let tentative = check(
        &mut p,
        0,
        Comparison::Ge,
        0,
        &[AddItem {
            item: 0,
            amount: 100,
        }],
    );
    let never = check(&mut p, 0, Comparison::Lt, 0, &[]);
    let rejected = logic(&mut p, LogicOp::And, &[tentative, never], &[]);
    let wait = check(&mut p, pity, Comparison::Lt, 3, &[]);
    let first = check(
        &mut p,
        pity,
        Comparison::Ge,
        3,
        &[AddItem { item: 0, amount: 1 }],
    );
    let condition = logic(
        &mut p,
        LogicOp::Or,
        &[rejected, wait, first, tentative],
        &[],
    );
    p.rules.push(Rule {
        id: "choose".into(),
        mode: RuleMode::PerDraw,
        condition,
    });
    once(&mut p, 0, 1, STOP);
    let p = build(&p);
    assert!(
        matches!(ExecutionPlan::new(&p).rules, RulePlan::Groups(g) if matches!(g[0], RuleGroup::Branch(..)))
    );
    compare(&p, INPUTS);
    assert_eq!(
        trace(&ExecutionPlan::new(&p), &mut Scratch::new(&p), 0, 0).inventory,
        [1, 3]
    );
}

#[test]
fn pure_short_circuit_costs_follow_the_written_tree() {
    for op in [LogicOp::And, LogicOp::Or] {
        for nested in [false, true] {
            for stop_at in 0..=3 {
                let mut p = empty_program();
                let [a, b, c] = [0, 1, 2].map(|i| {
                    let pass = (i == stop_at) == (op == LogicOp::Or);
                    check(&mut p, 0, Comparison::Ge, i64::from(!pass), &[])
                });
                let children = if nested {
                    vec![a, logic(&mut p, op, &[b, c], &[])]
                } else {
                    vec![a, b, c]
                };
                let condition = logic(&mut p, op, &children, &[AddItem { item: 0, amount: 1 }]);
                p.rules.push(Rule {
                    id: "short".into(),
                    mode: RuleMode::PerDraw,
                    condition,
                });
                p.termination_condition = check(&mut p, 0, Comparison::Ge, 0, &[STOP]);
                let p = build(&p);
                compare(&p, INPUTS);
                let t = trace(&ExecutionPlan::new(&p), &mut Scratch::new(&p), 0, 0);
                let cost = if nested { [2, 4, 5, 5] } else { [2, 3, 4, 4] };
                assert_eq!(t.steps, cost[stop_at] + t.inventory[0] as u64 + 2);
            }
        }
    }
}

#[test]
fn checkpoint_and_limit_preserve_partial_inventory_rng_and_first_error() {
    let mut jumps = collection();
    jumps.initial = actions(&mut jumps, &[SetItem { item: 0, amount: 0 }]);
    assert!(matches!(
        ExecutionPlan::new(&build(&jumps)).termination,
        TerminationPlan::Branch(_)
    ));
    for parts in [single(), collection(), jumps] {
        let p = build(&parts);
        let generic = ExecutionPlan::interpreter(&p, None);
        let plan = ExecutionPlan::new(&p);
        let n = trace(&generic, &mut Scratch::new(&p), 0, 17).steps;
        for offset in 1..=n {
            for cancelled in [true, false] {
                let cancel = CancelToken::new();
                if cancelled {
                    cancel.cancel();
                }
                let observe = |path: &ExecutionPlan<'_>| {
                    let mut scratch = Scratch::new(&p);
                    let mut run = scratch.start(
                        &p,
                        0,
                        17,
                        Some(RunControl {
                            cancel: &cancel,
                            stop_at: None,
                        }),
                    );
                    run.steps = if cancelled {
                        CANCEL_CHECK_INTERVAL
                    } else {
                        MAX_RUN_STEPS
                    } - offset;
                    let result = run.execute(path);
                    if cancelled {
                        assert!(matches!(result, Err(SimulationError::Cancelled)));
                    } else if offset == n {
                        assert!(result.is_ok());
                    } else {
                        assert!(matches!(
                            result,
                            Err(SimulationError::StepLimitExceeded { run_index: 17 })
                        ));
                    }
                    (
                        run.steps,
                        run.rng,
                        run.pool,
                        run.scratch.inventory.clone(),
                        run.stop,
                    )
                };
                assert_eq!(observe(&plan), observe(&generic));
            }
        }
    }
}

#[test]
fn exponential_shared_branch_stays_unexpanded_and_uncharged() {
    let mut p = empty_program();
    let first = check(&mut p, 0, Comparison::Ge, 0, &[STOP]);
    let mut shared = check(&mut p, 0, Comparison::Ge, 1, &[]);
    for _ in 0..80 {
        shared = logic(&mut p, LogicOp::Or, &[shared, shared], &[]);
    }
    p.termination_condition = logic(&mut p, LogicOp::Or, &[first, shared], &[]);
    let p = build(&p);
    let plan = ExecutionPlan::new(&p);
    assert!(matches!(plan.termination, TerminationPlan::Interpret));
    assert_eq!(trace(&plan, &mut Scratch::new(&p), 0, 0).steps, 3);
    compare(&p, INPUTS);
}

#[test]
fn ordered_action_overflow_precedes_termination_even_if_later_writes_reset() {
    let mut p = empty_program();
    p.initial = actions(
        &mut p,
        &[SetItem {
            item: 0,
            amount: i64::MAX,
        }],
    );
    once(&mut p, 0, 1, AddItem { item: 0, amount: 1 });
    once(&mut p, 0, 2, SetItem { item: 0, amount: 0 });
    p.termination_condition = check(&mut p, 0, Comparison::Ge, 0, &[STOP]);
    let p = build(&p);
    compare(&p, INPUTS);
    assert!(matches!(
        Scratch::new(&p).run(&ExecutionPlan::new(&p), 0, 17, None),
        Err(SimulationError::InventoryOverflow {
            item: 0,
            run_index: 17
        })
    ));
}
