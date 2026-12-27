use gachasimulate_types::{
    fixtures::deterministic_program, Action, ActionRange, Comparison, CompiledProgram,
    CompiledProgramParts, ConditionNode, ConfigItem, LogicOp, Pool, PoolEntry,
};
pub fn empty_program() -> CompiledProgramParts {
    let mut program = deterministic_program().into_parts();
    program.actions.clear();
    program.initial = ActionRange::EMPTY;
    program.every_draw = ActionRange::EMPTY;
    program.pool_entries[0].actions = ActionRange::EMPTY;
    program.condition_nodes.clear();
    program.termination_condition = check(&mut program, 0, Comparison::Lt, 0, &[]);
    program
}

pub fn actions(program: &mut CompiledProgramParts, actions: &[Action]) -> ActionRange {
    let begin = program.actions.len() as u32;
    program.actions.extend_from_slice(actions);
    ActionRange::new(begin, actions.len() as u32)
}

pub fn check(
    program: &mut CompiledProgramParts,
    item: u32,
    op: Comparison,
    value: i64,
    on_match: &[Action],
) -> u32 {
    let id = program.condition_nodes.len() as u32;
    let actions = actions(program, on_match);
    program.condition_nodes.push(ConditionNode::Check {
        item,
        op,
        value,
        actions,
    });
    id
}

pub fn logic(
    program: &mut CompiledProgramParts,
    op: LogicOp,
    children: &[u32],
    on_match: &[Action],
) -> u32 {
    let id = program.condition_nodes.len() as u32;
    let begin = program.condition_children.len() as u32;
    program.condition_children.extend_from_slice(children);
    let actions = actions(program, on_match);
    program.condition_nodes.push(ConditionNode::Logic {
        op,
        children: ActionRange::new(begin, children.len() as u32),
        actions,
    });
    id
}

pub fn item(program: &mut CompiledProgramParts, id: &str) -> u32 {
    let index = program.items.len() as u32;
    program.items.push(ConfigItem {
        id: id.into(),
        name: id.into(),
    });
    program.item_resolves.push(None);
    index
}

pub fn pool(program: &mut CompiledProgramParts, id: &str, on_draw: &[Action]) -> u32 {
    let index = program.pools.len() as u32;
    program.pools.push(Pool {
        id: id.into(),
        entries: ActionRange::new(program.pool_entries.len() as u32, 1),
    });
    let actions = actions(program, on_draw);
    program.pool_entries.push(PoolEntry {
        threshold: 1.0,
        actions,
    });
    index
}

pub fn build(parts: &CompiledProgramParts) -> CompiledProgram {
    CompiledProgram::try_from_parts(parts.clone()).unwrap()
}
