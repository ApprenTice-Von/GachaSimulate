use super::{ActionRange, Comparison, CompiledProgram, ConditionNode, LogicOp};
use std::collections::HashMap;

#[derive(Clone, Copy)]
pub(crate) struct Test {
    pub item: u32,
    pub op: Comparison,
    pub value: i64,
}

#[derive(Clone, Copy)]
pub(crate) struct Leaf {
    pub test: Test,
    pub actions: ActionRange,
    pub cost: u64,
}

pub(super) fn flat(p: &CompiledProgram, root: u32, op: LogicOp) -> Option<Vec<Leaf>> {
    fn visit(
        p: &CompiledProgram,
        id: u32,
        op: LogicOp,
        cost: &mut u64,
        out: &mut Vec<Leaf>,
    ) -> Option<()> {
        *cost += 1;
        match p.condition_nodes()[id as usize] {
            ConditionNode::Check {
                item,
                op,
                value,
                actions,
            } => out.push(Leaf {
                test: Test { item, op, value },
                actions,
                cost: *cost,
            }),
            ConditionNode::Logic {
                op: kind,
                children,
                actions,
            } if kind == op && (*cost == 1 || actions.count == 0) => {
                for &child in children.get(p.condition_children())? {
                    visit(p, child, op, cost, out)?;
                }
            }
            _ => return None,
        }
        Some(())
    }
    let mut out = Vec::new();
    visit(p, root, op, &mut 0, &mut out)?;
    Some(out)
}

// Count occurrences before expanding shared nodes. AND combines all successful
// children, OR selects one. Two action segments require the collector.
#[derive(Clone, Copy)]
struct Shape {
    size: usize,
    segments: usize,
}

pub(super) struct Compiler<'a> {
    p: &'a CompiledProgram,
    shapes: HashMap<u32, Shape>,
    remaining: usize,
}

impl<'a> Compiler<'a> {
    pub fn new(p: &'a CompiledProgram) -> Self {
        Self {
            p,
            shapes: HashMap::new(),
            remaining: (p.condition_nodes().len() + p.condition_children().len() + p.rules().len())
                .saturating_mul(2)
                .min(1_000_000),
        }
    }

    fn shape(&mut self, id: u32) -> Shape {
        if let Some(&s) = self.shapes.get(&id) {
            return s;
        }
        let mut size = 1usize;
        let mut segments = 0usize;
        let actions = match self.p.condition_nodes()[id as usize] {
            ConditionNode::Check { actions, .. } => actions,
            ConditionNode::Logic {
                actions,
                children,
                op,
            } => {
                for &c in children.get(self.p.condition_children()).unwrap() {
                    let child = self.shape(c);
                    size = size.saturating_add(child.size);
                    segments = match op {
                        LogicOp::And => segments.saturating_add(child.segments),
                        LogicOp::Or => segments.max(child.segments),
                    };
                }
                actions
            }
        };
        let s = Shape {
            size,
            segments: segments.saturating_add(usize::from(actions.count != 0)),
        };
        self.shapes.insert(id, s);
        s
    }

    pub fn reserve(&mut self, id: u32) -> bool {
        let shape = self.shape(id);
        if shape.segments > 1 || shape.size > self.remaining {
            return false;
        }
        self.remaining -= shape.size;
        true
    }

    pub fn compile(&self, id: u32) -> Vec<Jump> {
        let mut code = vec![];
        self.emit(id, [FAIL, PASS], &mut code);
        code
    }

    // Emit in reverse so both continuations are known. Fold logic-node
    // charges into the first visited check, including on nested short circuits.
    fn emit(&self, id: u32, mut next: [usize; 2], code: &mut Vec<Jump>) -> usize {
        match self.p.condition_nodes()[id as usize] {
            ConditionNode::Check {
                item,
                op,
                value,
                actions,
            } => {
                code.push(Jump {
                    test: Test { item, op, value },
                    next,
                    cost: 1,
                    select: (actions.count != 0).then_some(actions),
                });
                code.len() - 1
            }
            ConditionNode::Logic {
                op,
                children,
                actions,
            } => {
                let advance = usize::from(op == LogicOp::And);
                let mut first = 0;
                for &child in children
                    .get(self.p.condition_children())
                    .unwrap()
                    .iter()
                    .rev()
                {
                    first = self.emit(child, next, code);
                    // Entering another alternative discards tentative actions of a
                    // failed AND. An action-bearing OR cannot coexist with an outer
                    // segment on a successful path, so clearing this slot is safe.
                    if op == LogicOp::Or && actions.count == 0 && self.shapes[&id].segments != 0 {
                        code[first].select.get_or_insert(ActionRange::EMPTY);
                    }
                    next[advance] = first;
                }
                code[first].cost += 1;
                if actions.count != 0 {
                    code[first].select = Some(actions);
                }
                first
            }
        }
    }
}

pub(crate) const PASS: usize = usize::MAX;
pub(crate) const FAIL: usize = usize::MAX - 1;

pub(crate) struct Jump {
    pub test: Test,
    pub next: [usize; 2],
    pub cost: u64,
    pub select: Option<ActionRange>,
}
