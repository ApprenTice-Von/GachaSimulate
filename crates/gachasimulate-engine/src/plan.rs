use crate::{CompiledProgram, MAX_RUN_STEPS};
use gachasimulate_types::{Action, ActionRange, Comparison, ConditionNode, LogicOp, RuleMode};
use std::collections::{HashMap, HashSet};

mod conditions;
mod effects;

use conditions::{flat, Compiler};
pub(crate) use conditions::{Jump, Leaf, Test, FAIL, PASS};

pub(crate) struct ExecutionPlan<'a> {
    pub program: &'a CompiledProgram,
    pub rules: RulePlan,
    pub termination: TerminationPlan,
    pub single: Option<SinglePool>,
    #[cfg(test)]
    pub fallback: Option<effects::Fallback>,
}

pub(crate) enum RulePlan {
    Interpret,
    Groups(Vec<RuleGroup>),
}

pub(crate) enum RuleGroup {
    Original(usize),
    Branch(usize, Vec<Jump>),
    Ordered(usize, Vec<Threshold>),
    Stages(Vec<Threshold>),
}

#[derive(Clone, Copy)]
pub(crate) struct Threshold {
    pub item: u32,
    pub value: i64,
    pub actions: ActionRange,
}

pub(crate) enum TerminationPlan {
    Interpret,
    Check(ConditionNode),
    Prefix(Vec<Leaf>, ActionRange),
    Branch(Vec<Jump>),
}

pub(crate) struct SinglePool {
    pub counter: u32,
    pub awards: Vec<Award>,
    pub miss: u64,
}

pub(crate) struct Award {
    pub item: u32,
    pub amount: i64,
    pub target: Option<Target>,
}

#[derive(Clone, Copy)]
pub(crate) struct Target {
    pub value: i64,
    pub reason: u32,
    pub cost: u64,
}

fn stop(p: &CompiledProgram, r: ActionRange) -> Option<u32> {
    match r.get(p.actions())? {
        [Action::Terminate { reason }] => Some(*reason),
        _ => None,
    }
}

impl<'a> ExecutionPlan<'a> {
    pub fn new(p: &'a CompiledProgram) -> Self {
        let mut non_monotone = HashSet::new();
        if let Err(reason) = effects::visit(p, |_, a| {
            if let Action::SetItem { item, .. } | Action::ReduceItem { item, .. } = a {
                non_monotone.insert(item);
            }
        }) {
            return Self::interpreter(p, Some(reason));
        }
        let mut compiler = Compiler::new(p);
        let root = p.termination_condition();
        let node = p.condition_nodes()[root as usize];
        let bounded = compiler.reserve(root);
        let single = if bounded { single_pool(p, node) } else { None };
        let termination = if !bounded || single.is_some() {
            TerminationPlan::Interpret
        } else if let Some(prefix) = prefix(p, node, &non_monotone) {
            prefix
        } else {
            match node {
                ConditionNode::Check { .. } => TerminationPlan::Check(node),
                _ => TerminationPlan::Branch(compiler.compile(root)),
            }
        };
        let groups = if let Some(stages) = stages(p) {
            vec![RuleGroup::Stages(stages)]
        } else {
            rule_groups(p, &mut compiler)
        };
        Self {
            program: p,
            rules: RulePlan::Groups(groups),
            termination,
            single,
            #[cfg(test)]
            fallback: None,
        }
    }

    pub(super) fn interpreter(
        program: &'a CompiledProgram,
        _reason: Option<effects::Fallback>,
    ) -> Self {
        Self {
            program,
            rules: RulePlan::Interpret,
            termination: TerminationPlan::Interpret,
            single: None,
            #[cfg(test)]
            fallback: _reason,
        }
    }
}

// A confirmed comparison survives every reachable write, including
// nested draws and resolves. Only the root can contribute actions.
fn prefix(
    p: &CompiledProgram,
    node: ConditionNode,
    non_monotone: &HashSet<u32>,
) -> Option<TerminationPlan> {
    let ConditionNode::Logic {
        op: LogicOp::And,
        actions,
        ..
    } = node
    else {
        return None;
    };
    stop(p, actions)?;
    let leaves = flat(p, p.termination_condition(), LogicOp::And)?;
    for leaf in &leaves {
        let Test { item, op, .. } = leaf.test;
        if leaf.actions.count != 0
            || op != Comparison::Ge
            || non_monotone.contains(&item)
            || p.item_resolves()[item as usize].is_some()
        {
            return None;
        }
    }
    Some(TerminationPlan::Prefix(leaves, actions))
}

fn once(p: &CompiledProgram, i: usize) -> Option<Threshold> {
    let r = p.rules().get(i)?;
    match p.condition_nodes()[r.condition as usize] {
        ConditionNode::Check {
            item,
            op: Comparison::Ge,
            value,
            actions,
        } if r.mode == RuleMode::Once => Some(Threshold {
            item,
            value,
            actions,
        }),
        _ => None,
    }
}

fn simple_initial_state(p: &CompiledProgram) -> bool {
    matches!(
        p.initial().get(p.actions()).unwrap(),
        [] | [Action::Change { pool: 0 }]
    ) && p.item_resolves().iter().all(Option::is_none)
}

// No other source can introduce a future fragment or bypass a stage.
// Thus only the first unfired rule can match before its change executes.
fn stages(p: &CompiledProgram) -> Option<Vec<Threshold>> {
    if p.rules().is_empty() || p.rules().len() + 1 != p.pools().len() || !simple_initial_state(p) {
        return None;
    }
    let mut items = HashSet::new();
    let mut rules = vec![];
    for (i, pool) in p.pools().iter().enumerate() {
        let mut fragment = None;
        for e in pool.entries.get(p.pool_entries())? {
            match e.actions.get(p.actions())? {
                [] => (),
                &[Action::AddItem { item, .. }] if fragment.is_none_or(|f| f == item) => {
                    fragment = Some(item)
                }
                _ => return None,
            }
        }
        let fragment = fragment?;
        if !items.insert(fragment) {
            return None;
        }
        if i < p.rules().len() {
            let r = once(p, i)?;
            if r.item != fragment
                || r.value == 0
                || r.actions.get(p.actions())? != [Action::Change { pool: i as u32 + 1 }]
            {
                return None;
            }
            rules.push(r);
        }
    }
    if !p
        .every_draw()
        .get(p.actions())?
        .iter()
        .all(|a| matches!(a, Action::AddItem { item, .. } if !items.contains(item)))
    {
        return None;
    }
    // Even a manually assembled finish tree may write or change pools.
    let mut pending = vec![p.termination_condition()];
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        let actions = match p.condition_nodes()[id as usize] {
            ConditionNode::Check { actions, .. } => actions,
            ConditionNode::Logic {
                actions, children, ..
            } => {
                pending.extend_from_slice(children.get(p.condition_children())?);
                actions
            }
        };
        if actions.count != 0 && stop(p, actions).is_none() {
            return None;
        }
    }
    Some(rules)
}

// Every target was below threshold at the previous miss. Only the
// sampled item changed, so its bound target determines the first hit.
fn single_pool(p: &CompiledProgram, node: ConditionNode) -> Option<SinglePool> {
    if p.pools().len() != 1 || !p.rules().is_empty() || !simple_initial_state(p) {
        return None;
    }
    let &[Action::AddItem {
        item: counter,
        amount: 1,
    }] = p.every_draw().get(p.actions())?
    else {
        return None;
    };
    if matches!(node, ConditionNode::Logic { actions, .. } if actions.count != 0) {
        return None;
    }
    let leaves = flat(p, p.termination_condition(), LogicOp::Or)?;
    let miss = leaves.last()?.cost;
    let mut targets = HashMap::new();
    for l in leaves {
        let Test {
            item,
            op: Comparison::Ge,
            value,
        } = l.test
        else {
            return None;
        };
        if item == counter
            || value == 0
            || targets
                .insert(
                    item,
                    Target {
                        value,
                        cost: l.cost,
                        reason: stop(p, l.actions)?,
                    },
                )
                .is_some()
        {
            return None;
        }
    }
    let mut awards = vec![];
    for entry in p.pools()[0].entries.get(p.pool_entries())? {
        let &[Action::AddItem { item, amount }] = entry.actions.get(p.actions())? else {
            return None;
        };
        if item == counter || amount.checked_mul(MAX_RUN_STEPS as i64).is_none() {
            return None;
        }
        awards.push(Award {
            item,
            amount,
            target: targets.get(&item).copied(),
        });
    }
    Some(SinglePool {
        counter,
        awards,
        miss,
    })
}

fn rule_groups(p: &CompiledProgram, compiler: &mut Compiler<'_>) -> Vec<RuleGroup> {
    let mut groups = vec![];
    let mut i = 0;
    while i < p.rules().len() {
        if let Some(first) = once(p, i) {
            let mut rows = vec![first];
            while let Some(next) = once(p, i + rows.len()) {
                if next.item != first.item || next.value < rows.last().unwrap().value {
                    break;
                }
                rows.push(next);
            }
            if rows.len() > 1 {
                let end = i + rows.len();
                groups.push(RuleGroup::Ordered(i, rows));
                i = end;
                continue;
            }
        }
        let id = p.rules()[i].condition;
        if matches!(
            p.condition_nodes()[id as usize],
            ConditionNode::Logic { .. }
        ) && compiler.reserve(id)
        {
            groups.push(RuleGroup::Branch(i, compiler.compile(id)));
        } else {
            groups.push(RuleGroup::Original(i));
        }
        i += 1;
    }
    groups
}
