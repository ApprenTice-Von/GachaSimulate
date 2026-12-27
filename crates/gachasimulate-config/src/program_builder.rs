use std::collections::HashMap;
use std::fmt::Write;

use gachasimulate_types::MAX_REASONS;

use crate::source::{diagnostic, list, only_fields, safe_integer};
use crate::yaml::{mapping, Mapping, Value};
use crate::{
    is_identifier, Action, ActionRange, Comparison, CompileDiagnostic, ConditionNode, LogicOp,
    MAX_CONDITION_DEPTH,
};

#[derive(Default)]
pub(crate) struct Ids {
    pub(crate) items: HashMap<String, u32>,
    pub(crate) pools: HashMap<String, u32>,
}

#[derive(Default)]
pub(crate) struct Arena {
    pub(crate) actions: Vec<Action>,
    pub(crate) condition_nodes: Vec<ConditionNode>,
    pub(crate) condition_children: Vec<u32>,
    reasons: Vec<String>,
    reason_ids: HashMap<String, u32>,
}

#[derive(Clone, Copy)]
pub(crate) struct ConditionSummary {
    pub(crate) id: u32,
    pub(crate) has_actions: bool,
    pub(crate) every_path_terminates: bool,
}

struct ParentCondition<'a> {
    op: LogicOp,
    children: ActionRange,
    pending: std::iter::Enumerate<std::vec::IntoIter<Value<'a>>>,
    actions: ActionRange,
    path_len: usize,
    next_child: usize,
    has_actions: bool,
    every_path_terminates: bool,
    own_terminates: bool,
}

pub(crate) fn range(begin: usize, end: usize) -> ActionRange {
    // yaml::parse_document bounds both source trees and their expansion to u32.
    ActionRange::new(begin as u32, (end - begin) as u32)
}

fn expression<'a, T: Copy>(
    text: &'a str,
    operators: &[(&str, T)],
) -> Option<(&'a str, T, &'a str)> {
    let end = text
        .bytes()
        .position(|b| !(b.is_ascii_alphanumeric() || b == b'_'))?;
    let (id, operator) = text.split_at(end);
    if !is_identifier(id) {
        return None;
    }
    let operator = operator.trim_start_matches([' ', '\t']);
    let (op, number) = operators
        .iter()
        .find_map(|&(token, op)| operator.strip_prefix(token).map(|number| (op, number)))?;
    let number = number.trim_start_matches([' ', '\t']);
    (!number.is_empty() && number.bytes().all(|b| b.is_ascii_digit())).then_some((id, op, number))
}

#[derive(Clone, Copy)]
enum ItemOperation {
    Add,
    Reduce,
    Set,
}

const ITEM_OPERATORS: [(&str, ItemOperation); 3] = [
    ("+=", ItemOperation::Add),
    ("-=", ItemOperation::Reduce),
    ("=", ItemOperation::Set),
];

const COMPARISONS: [(&str, Comparison); 6] = [
    (">=", Comparison::Ge),
    ("<=", Comparison::Le),
    ("==", Comparison::Eq),
    ("!=", Comparison::Ne),
    (">", Comparison::Gt),
    ("<", Comparison::Lt),
];

impl Arena {
    pub(crate) fn add_actions(
        &mut self,
        ids: &Ids,
        raw: Value<'_>,
        path: &str,
    ) -> Result<ActionRange, CompileDiagnostic> {
        let begin = self.actions.len();
        let strings = if raw.is_null() {
            return Ok(range(begin, begin));
        } else if let Some(text) = raw.string() {
            vec![text]
        } else {
            list(raw, path)?
                .enumerate()
                .map(|(index, value)| {
                    value.string().ok_or_else(|| {
                        diagnostic(&format!("{path}[{index}]"), "must be an action string")
                    })
                })
                .collect::<Result<Vec<_>, _>>()?
        };
        for (index, text) in strings.into_iter().enumerate() {
            let action = self.action(ids, text, &format!("{path}[{index}]"))?;
            self.actions.push(action);
        }
        Ok(range(begin, self.actions.len()))
    }

    fn action(&mut self, ids: &Ids, value: &str, path: &str) -> Result<Action, CompileDiagnostic> {
        let text = value.trim();
        if let Some((id, op, number)) = expression(text, &ITEM_OPERATORS) {
            let &item = ids
                .items
                .get(id)
                .ok_or_else(|| diagnostic(path, format!("unknown item id: {id}")))?;
            let amount =
                safe_integer(number.parse().ok(), path, !matches!(op, ItemOperation::Set))?;
            return Ok(match op {
                ItemOperation::Add => Action::AddItem { item, amount },
                ItemOperation::Reduce => Action::ReduceItem { item, amount },
                ItemOperation::Set => Action::SetItem { item, amount },
            });
        }
        if let Some((command @ ("draw" | "change" | "terminate"), target)) = text.split_once(' ') {
            if command == "terminate" {
                return self.terminate(target, path);
            } else {
                let target = target.trim();
                let &pool = ids
                    .pools
                    .get(target)
                    .ok_or_else(|| diagnostic(path, format!("unknown pool id: {target}")))?;
                return Ok(if command == "draw" {
                    Action::Draw { pool }
                } else {
                    Action::Change { pool }
                });
            }
        }
        Err(diagnostic(path, format!("unsupported action: {value}")))
    }

    fn terminate(&mut self, text: &str, path: &str) -> Result<Action, CompileDiagnostic> {
        let target = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if target.is_empty() {
            return Err(diagnostic(path, "expected non-empty reason"));
        }
        let next = self.reasons.len() as u32;
        let reason = *self.reason_ids.entry(target.clone()).or_insert_with(|| {
            self.reasons.push(target);
            next
        });
        Ok(Action::Terminate { reason })
    }

    pub(crate) fn add_node(
        &mut self,
        node: ConditionNode,
        path: &str,
    ) -> Result<u32, CompileDiagnostic> {
        let id = self.condition_nodes.len();
        if id >= 2 * crate::YAML_TEXT_LIMIT {
            return Err(diagnostic(path, "too many condition nodes"));
        }
        self.condition_nodes.push(node);
        Ok(id as u32)
    }

    pub(crate) fn add_condition(
        &mut self,
        ids: &Ids,
        rule: Mapping<'_>,
        path: &str,
        finish: bool,
    ) -> Result<ConditionSummary, CompileDiagnostic> {
        if rule.get("tree").is_present() {
            only_fields(
                rule,
                path,
                if finish {
                    &["tree"]
                } else {
                    &["id", "mode", "tree"]
                },
            )?;
            return self.condition(ids, rule.get("tree"), &format!("{path}.tree"), None, 0);
        }
        if !rule.get("first").is_present() {
            return self.branch(ids, rule, path, finish, false);
        }
        only_fields(
            rule,
            path,
            if finish {
                &["first"]
            } else {
                &["id", "mode", "first"]
            },
        )?;
        let path = format!("{path}.first");
        let branches = list(rule.get("first"), &path)?;
        if branches.len() == 0 {
            return Err(diagnostic(&path, "must be non-empty"));
        }
        let begin = self.condition_children.len();
        let end = begin + branches.len();
        self.condition_children.resize(end, 0);
        let actions = ActionRange::new(self.actions.len() as u32, 0);
        let mut has_actions = false;
        let mut every_path_terminates = true;
        for (i, branch) in branches.enumerate() {
            let path = format!("{path}[{i}]");
            let summary = self.branch(ids, mapping(branch, &path)?, &path, finish, true)?;
            self.condition_children[begin + i] = summary.id;
            has_actions |= summary.has_actions;
            every_path_terminates &= summary.every_path_terminates;
        }
        let id = self.add_node(
            ConditionNode::Logic {
                op: LogicOp::Or,
                children: range(begin, end),
                actions,
            },
            &path,
        )?;
        Ok(ConditionSummary {
            id,
            has_actions,
            every_path_terminates,
        })
    }

    fn branch(
        &mut self,
        ids: &Ids,
        branch: Mapping<'_>,
        path: &str,
        finish: bool,
        first: bool,
    ) -> Result<ConditionSummary, CompileDiagnostic> {
        only_fields(
            branch,
            path,
            if finish {
                &["when", "do", "stop"]
            } else if first {
                &["when", "do"]
            } else {
                &["id", "mode", "when", "do"]
            },
        )?;
        let mut actions = self.add_actions(ids, branch.get("do"), &format!("{path}.do"))?;
        if finish {
            let stop_path = format!("{path}.stop");
            let text = branch
                .get("stop")
                .string()
                .ok_or_else(|| diagnostic(&stop_path, "expected non-empty reason string"))?;
            let stop = self.terminate(text, &stop_path)?;
            self.actions.push(stop);
            actions.count += 1;
        }
        self.condition(
            ids,
            branch.get("when"),
            &format!("{path}.when"),
            Some(actions),
            usize::from(first),
        )
    }

    // Pure predicates receive actions only at the branch root. Explicit trees
    // store each node's own actions. Both use the same iterative depth check.
    fn condition(
        &mut self,
        ids: &Ids,
        raw: Value<'_>,
        path: &str,
        root_actions: Option<ActionRange>,
        depth: usize,
    ) -> Result<ConditionSummary, CompileDiagnostic> {
        let mut parents: Vec<ParentCondition<'_>> = Vec::new();
        let mut path = path.to_owned();
        let mut raw = raw;
        loop {
            if parents.len() + depth >= MAX_CONDITION_DEPTH {
                return Err(diagnostic(
                    &path,
                    format!("condition depth exceeds {MAX_CONDITION_DEPTH}"),
                ));
            }
            let pure = root_actions.is_some();
            let node = if pure && raw.string().is_some() {
                None
            } else {
                Some(mapping(raw, &path)?)
            };
            let actions = match root_actions {
                Some(actions) if parents.is_empty() => actions,
                Some(_) => ActionRange::new(self.actions.len() as u32, 0),
                None => {
                    self.add_actions(ids, node.expect("tree").get("do"), &format!("{path}.do"))?
                }
            };
            let own_terminates = actions
                .get(&self.actions)
                .expect("arena range")
                .iter()
                .any(|action| matches!(action, Action::Terminate { .. }));
            let mut summary = if node.is_none_or(|n| !pure && n.get("check").is_present()) {
                let (check, check_path) = if let Some(node) = node {
                    only_fields(node, &path, &["check", "do"])?;
                    (node.get("check"), format!("{path}.check"))
                } else {
                    (raw, path.clone())
                };
                let text = check
                    .string()
                    .ok_or_else(|| diagnostic(&check_path, "must be a condition string"))?;
                let (id, op, number) = expression(text.trim(), &COMPARISONS)
                    .ok_or_else(|| diagnostic(&check_path, "unsupported condition"))?;
                let &item = ids
                    .items
                    .get(id)
                    .ok_or_else(|| diagnostic(&check_path, format!("unknown item id: {id}")))?;
                let value = safe_integer(number.parse().ok(), &check_path, false)?;
                let id = self.add_node(
                    ConditionNode::Check {
                        item,
                        op,
                        value,
                        actions,
                    },
                    &path,
                )?;
                ConditionSummary {
                    id,
                    has_actions: actions.count > 0,
                    every_path_terminates: own_terminates,
                }
            } else {
                let node = node.expect("logic mapping");
                let (key, op) = if node.get("all").is_present() {
                    ("all", LogicOp::And)
                } else {
                    ("any", LogicOp::Or)
                };
                if pure {
                    only_fields(node, &path, &[key])?;
                } else {
                    only_fields(node, &path, &[key, "do"])?;
                }
                let children_path = format!("{path}.{key}");
                let children = list(node.get(key), &children_path)?.collect::<Vec<_>>();
                let begin = self.condition_children.len();
                let end = begin + children.len();
                let mut pending = children.into_iter().enumerate();
                let Some((_, first)) = pending.next() else {
                    return Err(diagnostic(&children_path, "must be non-empty"));
                };
                self.condition_children.resize(end, 0);
                parents.push(ParentCondition {
                    op,
                    children: range(begin, end),
                    pending,
                    actions,
                    path_len: children_path.len(),
                    next_child: begin,
                    has_actions: actions.count > 0,
                    every_path_terminates: op == LogicOp::Or,
                    own_terminates,
                });
                path = children_path;
                path.push_str("[0]");
                raw = first;
                continue;
            };

            loop {
                let Some(parent) = parents.last_mut() else {
                    return Ok(summary);
                };
                self.condition_children[parent.next_child] = summary.id;
                parent.next_child += 1;
                parent.has_actions |= summary.has_actions;
                match parent.op {
                    LogicOp::And => parent.every_path_terminates |= summary.every_path_terminates,
                    LogicOp::Or => parent.every_path_terminates &= summary.every_path_terminates,
                }
                path.truncate(parent.path_len);
                if let Some((index, next)) = parent.pending.next() {
                    write!(path, "[{index}]").expect("writing to String");
                    raw = next;
                    break;
                }
                let parent = parents.pop().expect("active parent");
                let id = self.add_node(
                    ConditionNode::Logic {
                        op: parent.op,
                        children: parent.children,
                        actions: parent.actions,
                    },
                    &path,
                )?;
                summary = ConditionSummary {
                    id,
                    has_actions: parent.has_actions,
                    every_path_terminates: parent.own_terminates || parent.every_path_terminates,
                };
            }
        }
    }

    pub(crate) fn sort_reasons(&mut self) -> Vec<String> {
        let mut reasons: Vec<_> = std::mem::take(&mut self.reasons)
            .into_iter()
            .enumerate()
            .collect();
        reasons.sort_unstable_by(|(_, a), (_, b)| a.cmp(b));
        let mut remap = vec![0; reasons.len()];
        for (new, &(old, _)) in reasons.iter().enumerate() {
            remap[old] = new as u32;
        }
        for action in &mut self.actions {
            if let Action::Terminate { reason } = action {
                *reason = remap[*reason as usize];
            }
        }
        reasons.into_iter().map(|(_, reason)| reason).collect()
    }

    pub(crate) fn check_reason_limit(
        &self,
        termination: Option<&Self>,
    ) -> Result<(), CompileDiagnostic> {
        let error = || diagnostic("reasons", "invalid reason count");
        let available = MAX_REASONS
            .checked_sub(self.reasons.len())
            .ok_or_else(error)?;
        if let Some(termination) = termination.filter(|term| term.reasons.len() > available) {
            let additional = termination
                .reasons
                .iter()
                .filter(|reason| !self.reason_ids.contains_key(*reason))
                .take(available + 1)
                .count();
            if additional <= available {
                return Ok(());
            }
            return Err(error());
        }
        Ok(())
    }
}
