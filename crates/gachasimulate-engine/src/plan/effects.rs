//! Visit possible effects, without expanding shared subtrees or materializing
//! transitive item sets. The caller can filter the original typed actions.
//! A failed walk invalidates all observations, including negative proofs.

use std::collections::HashSet;

use gachasimulate_types::{Action, ActionRange, ConditionNode};

use crate::CompiledProgram;

#[derive(Debug, Copy, Clone, PartialEq, Eq, Hash)]
pub(super) enum Site {
    Initial,
    EveryDraw,
    Pool(u32),
    Resolve(u32),
    Condition(u32),
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub(crate) enum Fallback {
    Cycle,
    Limit,
}

pub(super) fn visit(
    p: &CompiledProgram,
    mut observe: impl FnMut(Site, Action),
) -> Result<(), Fallback> {
    visit_bounded(p, 1_000_000, &mut observe)
}

fn visit_bounded(
    p: &CompiledProgram,
    mut remaining: usize,
    observe: &mut impl FnMut(Site, Action),
) -> Result<(), Fallback> {
    // Charge edges and range lengths too: distinct roots may alias arenas.
    let mut charge = |n| {
        remaining = remaining.checked_sub(n).ok_or(Fallback::Limit)?;
        Ok(())
    };
    let mut active = HashSet::new();
    let mut done = HashSet::new();
    let mut stack = Vec::new();
    let roots = [Site::Initial, Site::EveryDraw]
        .into_iter()
        .chain((0..p.pools().len()).map(|i| Site::Pool(i as u32)))
        .chain(p.rules().iter().map(|r| Site::Condition(r.condition)))
        .chain([Site::Condition(p.termination_condition())]);
    for root in roots {
        charge(1)?;
        stack.push((root, false));
        while let Some((site, leaving)) = stack.pop() {
            if leaving {
                active.remove(&site);
                done.insert(site);
                continue;
            }
            if done.contains(&site) {
                continue;
            }
            if !active.insert(site) {
                return Err(Fallback::Cycle);
            }
            stack.push((site, true));
            let mut scan = |range: ActionRange| {
                charge(1 + range.count as usize)?;
                for &action in range.get(p.actions()).expect("validated action range") {
                    observe(site, action);
                    match action {
                        Action::Draw { pool } => stack.push((Site::Pool(pool), false)),
                        Action::AddItem { item, .. } | Action::SetItem { item, .. } => {
                            if p.item_resolves()[item as usize].is_some() {
                                stack.push((Site::Resolve(item), false));
                            }
                        }
                        Action::Terminate { .. } => break,
                        Action::ReduceItem { .. } | Action::Change { .. } => {}
                    }
                }
                Ok::<_, Fallback>(())
            };
            match site {
                Site::Initial => scan(p.initial())?,
                Site::EveryDraw => scan(p.every_draw())?,
                Site::Resolve(item) => scan(p.item_resolves()[item as usize].unwrap().actions)?,
                Site::Pool(pool) => {
                    let entries = p.pools()[pool as usize]
                        .entries
                        .get(p.pool_entries())
                        .unwrap();
                    for entry in entries {
                        scan(entry.actions)?;
                    }
                }
                Site::Condition(index) => match p.condition_nodes()[index as usize] {
                    ConditionNode::Check { actions, .. } => scan(actions)?,
                    ConditionNode::Logic {
                        actions, children, ..
                    } => {
                        scan(actions)?;
                        charge(children.count as usize)?;
                        stack.extend(
                            children
                                .get(p.condition_children())
                                .unwrap()
                                .iter()
                                .map(|&c| (Site::Condition(c), false)),
                        );
                    }
                },
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{ExecutionPlan, RulePlan, TerminationPlan};
    use gachasimulate_types::{fixtures::deterministic_program, ItemResolve, Rule, RuleMode};

    #[test]
    fn visits_writes_and_calls_once_per_site_including_nested_resolution() {
        let mut parts = deterministic_program().into_parts();
        parts.actions.extend([
            Action::ReduceItem { item: 0, amount: 1 },
            Action::Draw { pool: 0 },
            Action::Change { pool: 0 },
            Action::Terminate { reason: 0 },
            Action::Draw { pool: 0 },
        ]);
        parts.item_resolves[0] = Some(ItemResolve {
            retain: 1,
            reduce_per_batch: 1,
            actions: ActionRange::new(4, 2),
        });
        parts.pool_entries[0].actions = ActionRange::new(6, 3);
        parts.rules.push(Rule {
            id: "bonus".into(),
            mode: RuleMode::Once,
            condition: 1,
        });
        parts.condition_nodes.push(ConditionNode::Check {
            item: 0,
            op: gachasimulate_types::Comparison::Ge,
            value: 1,
            actions: parts.every_draw,
        });
        let p = CompiledProgram::try_from_parts(parts).unwrap();
        let mut sites = Vec::new();
        visit(&p, |site, action| sites.push((site, action))).unwrap();
        let expected = [
            (Site::Initial, 0),
            (Site::EveryDraw, 1),
            (Site::Pool(0), 6),
            (Site::Pool(0), 7),
            (Site::Resolve(0), 4),
            (Site::Resolve(0), 5),
            (Site::Condition(1), 1),
            (Site::Condition(0), 3),
        ];
        assert_eq!(sites.len(), expected.len());
        for (site, index) in expected {
            assert!(sites.contains(&(site, p.actions()[index])));
        }
        assert_eq!(visit_bounded(&p, 3, &mut |_, _| {}), Err(Fallback::Limit));
    }

    #[test]
    fn mixed_call_cycle_falls_back_without_rejecting_the_program() {
        let mut parts = deterministic_program().into_parts();
        parts.actions.extend([
            Action::ReduceItem { item: 0, amount: 1 },
            Action::Draw { pool: 0 },
        ]);
        parts.item_resolves[0] = Some(ItemResolve {
            retain: 3,
            reduce_per_batch: 1,
            actions: ActionRange::new(4, 2),
        });
        let p = CompiledProgram::try_from_parts(parts).unwrap();
        let plan = ExecutionPlan::new(&p);
        assert_eq!(plan.fallback, Some(Fallback::Cycle));
        assert!(matches!(plan.rules, RulePlan::Interpret));
        assert!(matches!(plan.termination, TerminationPlan::Interpret));
        assert_eq!(crate::run_single_deterministic(&p, 0, 0).unwrap().value, 3);
    }
}
