use std::sync::atomic::{AtomicU64, Ordering};

use gachasimulate_types::{Action, ActionRange, Comparison, ConditionNode, LogicOp, RuleMode};

use crate::{
    plan::{
        ExecutionPlan, Jump, RuleGroup, RulePlan, SinglePool, TerminationPlan, Test, Threshold,
        FAIL, PASS,
    },
    rng::RunRng,
    CancelToken, CompiledProgram, ResultRecord, SimulationError, MAX_FRAME_DEPTH, MAX_RUN_STEPS,
};

const CANCEL_CHECK_INTERVAL: u64 = 4096;

#[derive(Clone, Copy)]
pub(crate) struct RunControl<'a> {
    pub cancel: &'a CancelToken,
    pub stop_at: Option<&'a AtomicU64>,
}

impl RunControl<'_> {
    fn check(self, run_index: u64) -> Result<(), SimulationError> {
        if self.cancel.is_cancelled()
            || self
                .stop_at
                .is_some_and(|stop_at| run_index >= stop_at.load(Ordering::Relaxed))
        {
            return Err(SimulationError::Cancelled);
        }
        Ok(())
    }
}

struct Frame {
    range: ActionRange,
    offset: u32,
    repeats: u64,
}

pub(crate) struct Scratch {
    inventory: Vec<i64>,
    // For an individual once rule this is 0 or 1. Ordered groups use
    // their first slot to store the length of the fired prefix.
    fired: Vec<usize>,
    #[cfg(test)]
    comparisons: u64,
    frames: Vec<Frame>,
    collected_actions: Vec<ActionRange>,
}

impl Scratch {
    pub(crate) fn new(program: &CompiledProgram) -> Self {
        Self {
            inventory: vec![0; program.items().len()],
            fired: vec![0; program.rules().len()],
            #[cfg(test)]
            comparisons: 0,
            frames: Vec::new(),
            collected_actions: Vec::new(),
        }
    }

    pub(crate) fn run(
        &mut self,
        plan: &ExecutionPlan<'_>,
        seed: i64,
        run_index: u64,
        control: Option<RunControl<'_>>,
    ) -> Result<ResultRecord, SimulationError> {
        if let Some(control) = control {
            control.check(run_index)?;
        }
        self.start(plan.program, seed, run_index, control)
            .execute(plan)
    }

    fn start<'a>(
        &'a mut self,
        program: &'a CompiledProgram,
        seed: i64,
        run_index: u64,
        control: Option<RunControl<'a>>,
    ) -> Run<'a> {
        self.inventory.fill(0);
        self.fired.fill(0);
        #[cfg(test)]
        {
            self.comparisons = 0;
        }
        self.frames.clear();
        self.collected_actions.clear();
        Run {
            program,
            scratch: self,
            rng: RunRng::new(seed, run_index),
            run_index,
            control,
            pool: 0,
            stop: false,
            reason: 0,
            steps: 0,
        }
    }
}

struct Run<'a> {
    program: &'a CompiledProgram,
    scratch: &'a mut Scratch,
    rng: RunRng,
    run_index: u64,
    control: Option<RunControl<'a>>,
    pool: u32,
    stop: bool,
    reason: u32,
    steps: u64,
}

impl Run<'_> {
    fn execute(&mut self, plan: &ExecutionPlan<'_>) -> Result<ResultRecord, SimulationError> {
        self.execute_actions(self.program.initial())?;
        let mut prefix = 0;
        if let Some(single) = &plan.single {
            self.accumulate(single)?;
        }
        while !self.stop {
            self.execute_actions(self.program.every_draw())?;
            if self.stop {
                break;
            }
            let actions = self.draw(self.pool);
            self.execute_actions(actions)?;
            if self.stop {
                break;
            }
            self.execute_rules(&plan.rules)?;
            if self.stop {
                break;
            }
            match &plan.termination {
                TerminationPlan::Prefix(leaves, actions) => {
                    let mut cost = 0;
                    while let Some(l) = leaves.get(prefix) {
                        self.charge(l.cost - cost)?;
                        cost = l.cost;
                        if !self.test(l.test) {
                            break;
                        }
                        prefix += 1;
                    }
                    if prefix == leaves.len() {
                        self.execute_actions(*actions)?;
                    }
                }
                TerminationPlan::Branch(code) => {
                    if let Some(actions) = self.branch(code)? {
                        self.execute_actions(actions)?;
                    }
                }
                other => {
                    let node = if let TerminationPlan::Check(n) = other {
                        *n
                    } else {
                        self.program.condition_nodes()
                            [self.program.termination_condition() as usize]
                    };
                    if self.matches(node)? {
                        self.execute_collected()?;
                    }
                }
            }
        }

        let value = self.scratch.inventory[self.program.result_item() as usize];
        Ok(ResultRecord {
            value: u64::try_from(value).map_err(|_| SimulationError::NegativeResultItem {
                run_index: self.run_index,
                value,
            })?,
            reason_index: self.reason,
        })
    }

    fn execute_rules(&mut self, rules: &RulePlan) -> Result<(), SimulationError> {
        match rules {
            RulePlan::Interpret => {
                for (index, rule) in self.program.rules().iter().enumerate() {
                    self.execute_rule(index, rule.mode, rule.condition)?;
                    if self.stop {
                        break;
                    }
                }
            }
            RulePlan::Groups(groups) => {
                for group in groups {
                    match group {
                        RuleGroup::Original(i) => {
                            let r = &self.program.rules()[*i];
                            self.execute_rule(*i, r.mode, r.condition)?;
                        }
                        RuleGroup::Ordered(i, rows) => self.ordered(*i, rows)?,
                        RuleGroup::Stages(rows) => self.ordered(0, rows)?,
                        RuleGroup::Branch(i, code) => {
                            let mode = self.program.rules()[*i].mode;
                            if mode == RuleMode::Once && self.scratch.fired[*i] != 0 {
                                continue;
                            }
                            while let Some(actions) = self.branch(code)? {
                                if mode == RuleMode::Once {
                                    self.scratch.fired[*i] = 1;
                                }
                                self.execute_actions(actions)?;
                                if self.stop || mode != RuleMode::Repeat {
                                    break;
                                }
                            }
                        }
                    }
                    if self.stop {
                        return Ok(());
                    }
                }
            }
        }
        Ok(())
    }

    fn ordered(&mut self, start: usize, rows: &[Threshold]) -> Result<(), SimulationError> {
        let mut i = self.scratch.fired[start];
        while let Some(r) = rows.get(i) {
            self.step()?;
            if !self.test(Test {
                item: r.item,
                op: Comparison::Ge,
                value: r.value,
            }) {
                // Later thresholds also fail (or later stages still have zero).
                return self.charge((rows.len() - i - 1) as u64);
            }
            i += 1;
            self.scratch.fired[start] = i;
            self.execute_actions(r.actions)?;
            // Rewards may reset the counter or advance across several thresholds.
            if self.stop {
                break;
            }
        }
        Ok(())
    }

    fn accumulate(&mut self, plan: &SinglePool) -> Result<(), SimulationError> {
        let entries = self.program.pools()[0]
            .entries
            .get(self.program.pool_entries())
            .unwrap();
        loop {
            // Charge before each observable change, including RNG consumption
            // between the counter and award actions.
            self.step()?;
            self.scratch.inventory[plan.counter as usize] += 1;
            let award = &plan.awards[self.rng.entry_index(entries)];
            self.step()?;
            let value = &mut self.scratch.inventory[award.item as usize];
            *value += award.amount;
            let value = *value;
            #[cfg(test)]
            {
                self.scratch.comparisons += u64::from(award.target.is_some());
            }
            if let Some(t) = award.target.filter(|t| value >= t.value) {
                self.charge(t.cost)?;
                self.step()?;
                self.reason = t.reason;
                self.stop = true;
                return Ok(());
            }
            self.charge(plan.miss)?;
        }
    }

    fn branch(&mut self, code: &[Jump]) -> Result<Option<ActionRange>, SimulationError> {
        let mut pc = code.len() - 1;
        let mut actions = ActionRange::EMPTY;
        loop {
            let j = &code[pc];
            self.charge(j.cost)?;
            if let Some(a) = j.select {
                actions = a;
            }
            pc = j.next[self.test(j.test) as usize];
            match pc {
                PASS => return Ok(Some(actions)),
                FAIL => return Ok(None),
                _ => (),
            }
        }
    }

    fn test(&mut self, t: Test) -> bool {
        #[cfg(test)]
        {
            self.scratch.comparisons += 1;
        }
        let v = self.scratch.inventory[t.item as usize];
        match t.op {
            Comparison::Eq => v == t.value,
            Comparison::Ne => v != t.value,
            Comparison::Lt => v < t.value,
            Comparison::Le => v <= t.value,
            Comparison::Gt => v > t.value,
            Comparison::Ge => v >= t.value,
        }
    }

    fn charge(&mut self, n: u64) -> Result<(), SimulationError> {
        if n < CANCEL_CHECK_INTERVAL - self.steps % CANCEL_CHECK_INTERVAL
            && self.steps + n <= MAX_RUN_STEPS
        {
            self.steps += n;
        } else {
            for _ in 0..n {
                self.step()?;
            }
        }
        Ok(())
    }

    fn execute_rule(
        &mut self,
        index: usize,
        mode: RuleMode,
        condition: u32,
    ) -> Result<(), SimulationError> {
        if mode == RuleMode::Once && self.scratch.fired[index] != 0 {
            return Ok(());
        }
        while self.matches(self.program.condition_nodes()[condition as usize])? {
            if mode == RuleMode::Once {
                self.scratch.fired[index] = 1;
            }
            self.execute_collected()?;
            if self.stop || mode != RuleMode::Repeat {
                break;
            }
        }
        Ok(())
    }

    fn step(&mut self) -> Result<(), SimulationError> {
        self.steps += 1;
        if self.steps > MAX_RUN_STEPS {
            return Err(SimulationError::StepLimitExceeded {
                run_index: self.run_index,
            });
        }
        if self.steps.is_multiple_of(CANCEL_CHECK_INTERVAL) {
            if let Some(control) = self.control {
                control.check(self.run_index)?;
            }
        }
        Ok(())
    }

    fn draw(&mut self, pool: u32) -> ActionRange {
        let entries = self.program.pools()[pool as usize]
            .entries
            .get(self.program.pool_entries())
            .expect("validated pool entry range");
        entries[self.rng.entry_index(entries)].actions
    }

    fn matches(&mut self, condition: ConditionNode) -> Result<bool, SimulationError> {
        self.scratch.collected_actions.clear();
        self.collect_node(condition)
    }

    // Program validation bounds condition recursion depth. Each failed child
    // rolls back its own ranges before returning to its parent.
    fn collect_node(&mut self, node: ConditionNode) -> Result<bool, SimulationError> {
        self.step()?;
        let start = self.scratch.collected_actions.len();
        let matched = match node {
            ConditionNode::Check {
                item,
                op,
                value,
                actions,
            } => {
                #[cfg(test)]
                {
                    self.scratch.comparisons += 1;
                }
                let inventory = self.scratch.inventory[item as usize];
                let matched = match op {
                    Comparison::Eq => inventory == value,
                    Comparison::Ne => inventory != value,
                    Comparison::Lt => inventory < value,
                    Comparison::Le => inventory <= value,
                    Comparison::Gt => inventory > value,
                    Comparison::Ge => inventory >= value,
                };
                if matched && actions.count != 0 {
                    self.scratch.collected_actions.push(actions);
                }
                matched
            }
            ConditionNode::Logic {
                op,
                children,
                actions,
            } => {
                if actions.count != 0 {
                    self.scratch.collected_actions.push(actions);
                }
                let children = children
                    .get(self.program.condition_children())
                    .expect("validated condition child range");
                // AND stops on false, OR on true.
                let short_circuit = op == LogicOp::Or;
                let mut matched = !short_circuit;
                for &child in children {
                    if self.collect_node(self.program.condition_nodes()[child as usize])?
                        == short_circuit
                    {
                        matched = short_circuit;
                        break;
                    }
                }
                matched
            }
        };
        if !matched {
            self.scratch.collected_actions.truncate(start);
        }
        Ok(matched)
    }

    fn execute_collected(&mut self) -> Result<(), SimulationError> {
        for index in 0..self.scratch.collected_actions.len() {
            self.execute_actions(self.scratch.collected_actions[index])?;
            if self.stop {
                break;
            }
        }
        Ok(())
    }

    fn push_frame(&mut self, range: ActionRange, repeats: u64) -> Result<(), SimulationError> {
        if self.scratch.frames.len() >= MAX_FRAME_DEPTH {
            return Err(SimulationError::FrameDepthLimitExceeded {
                run_index: self.run_index,
            });
        }
        self.scratch.frames.push(Frame {
            range,
            offset: 0,
            repeats,
        });
        Ok(())
    }

    fn enqueue_resolve(&mut self, item: usize) -> Result<(), SimulationError> {
        if let Some(resolve) = self.program.item_resolves()[item] {
            let surplus = i128::from(self.scratch.inventory[item]) - i128::from(resolve.retain);
            if surplus > 0 {
                let batches = surplus as u64 / resolve.reduce_per_batch;
                if batches > 0 {
                    self.push_frame(resolve.actions, batches)?;
                }
            }
        }
        Ok(())
    }

    fn execute_actions(&mut self, actions: ActionRange) -> Result<(), SimulationError> {
        if actions.count == 0 {
            return Ok(());
        }
        self.push_frame(actions, 1)?;
        while let Some(frame) = self.scratch.frames.last_mut() {
            if frame.offset == frame.range.count {
                frame.repeats -= 1;
                if frame.repeats == 0 {
                    self.scratch.frames.pop();
                } else {
                    frame.offset = 0;
                }
                continue;
            }

            let index = (frame.range.begin + frame.offset) as usize;
            frame.offset += 1;
            self.step()?;
            let overflow = |item| SimulationError::InventoryOverflow {
                run_index: self.run_index,
                item,
            };
            match self.program.actions()[index] {
                Action::AddItem { item, amount } => {
                    let inventory = &mut self.scratch.inventory[item as usize];
                    *inventory = inventory
                        .checked_add(amount)
                        .ok_or_else(|| overflow(item))?;
                    self.enqueue_resolve(item as usize)?;
                }
                Action::ReduceItem { item, amount } => {
                    let inventory = &mut self.scratch.inventory[item as usize];
                    *inventory = inventory
                        .checked_sub(amount)
                        .ok_or_else(|| overflow(item))?;
                }
                Action::SetItem { item, amount } => {
                    self.scratch.inventory[item as usize] = amount;
                    self.enqueue_resolve(item as usize)?;
                }
                Action::Draw { pool } => {
                    let actions = self.draw(pool);
                    self.push_frame(actions, 1)?;
                }
                Action::Change { pool } => self.pool = pool,
                Action::Terminate { reason } => {
                    self.stop = true;
                    self.reason = reason;
                    self.scratch.frames.clear();
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod differential;

#[cfg(test)]
mod tests {
    use gachasimulate_types::fixtures::deterministic_program;

    use super::*;

    #[test]
    fn an_active_run_observes_cancellation_at_its_next_step_checkpoint() {
        let program = deterministic_program();
        let mut scratch = Scratch::new(&program);
        let cancel = CancelToken::new();
        let mut run = Run {
            program: &program,
            scratch: &mut scratch,
            rng: RunRng::new(0, 0),
            run_index: 0,
            control: Some(RunControl {
                cancel: &cancel,
                stop_at: None,
            }),
            pool: 0,
            stop: false,
            reason: 0,
            steps: CANCEL_CHECK_INTERVAL - 2,
        };
        run.step().unwrap();
        cancel.cancel();
        assert!(matches!(run.step(), Err(SimulationError::Cancelled)));
    }
}

#[cfg(test)]
mod benchmark;

#[cfg(test)]
#[path = "../tests/support/program.rs"]
mod program;
