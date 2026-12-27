use std::ops::Range;

use gachasimulate_types::{ConditionNode, RuleMode};

use crate::CompiledProgram;

mod effects;

pub(crate) struct ExecutionPlan<'a> {
    pub program: &'a CompiledProgram,
    pub rules: RulePlan,
    pub termination: TerminationPlan,
    #[cfg(test)]
    pub fallback: Option<effects::Fallback>,
}

pub(crate) enum RulePlan {
    Interpret,
    Groups(Vec<RuleGroup>),
}

pub(crate) struct RuleGroup {
    pub indices: Range<usize>,
    pub mode: RuleMode,
}

#[derive(Clone, Copy)]
pub(crate) enum TerminationPlan {
    Interpret,
    Check(ConditionNode),
}

impl<'a> ExecutionPlan<'a> {
    pub fn new(program: &'a CompiledProgram) -> Self {
        // Manually assembled programs need not satisfy compiler call-graph
        // guarantees. Never reject one here: runtime errors belong to its run.
        if let Err(reason) = effects::visit(program, |_, _| {}) {
            return Self::interpreter(program, Some(reason));
        }
        let mut groups = Vec::new();
        let mut start = 0;
        for group in program.rules().chunk_by(|a, b| a.mode == b.mode) {
            let end = start + group.len();
            groups.push(RuleGroup {
                indices: start..end,
                mode: group[0].mode,
            });
            start = end;
        }
        let termination = match program.condition_nodes()[program.termination_condition() as usize]
        {
            check @ ConditionNode::Check { .. } => TerminationPlan::Check(check),
            ConditionNode::Logic { .. } => TerminationPlan::Interpret,
        };
        Self {
            program,
            rules: RulePlan::Groups(groups),
            termination,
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
            #[cfg(test)]
            fallback: _reason,
        }
    }
}
