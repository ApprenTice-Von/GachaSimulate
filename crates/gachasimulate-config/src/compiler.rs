use std::collections::{HashMap, HashSet};

use crate::program_builder::{range, Arena, Ids};
use crate::source::{
    config_items, diagnostic, list, only_fields, read_config_manifest, safe_integer,
};
use crate::yaml::{self, mapping, Value};
use crate::{
    is_identifier, Action, ActionRange, BatchValidationError, Comparison, CompileDiagnostic,
    CompileError, CompiledProgram, CompiledProgramParts, ConditionNode, ConfigItem, ConfigSnapshot,
    ItemResolve, Pool, PoolEntry, Rule, RuleMode, TerminationSource, CONFIG_FILE,
};

pub fn compile_yaml(
    config_yaml: &str,
    termination_yaml: &str,
    manifest_yaml: &str,
    result_item: &str,
) -> Result<CompiledProgram, CompileError> {
    read_config_manifest(manifest_yaml)?;
    Ok(prepare(config_yaml)?.compile(termination_yaml, result_item)?)
}

fn in_file(mut error: CompileDiagnostic, file: &str) -> CompileDiagnostic {
    error.message = format!("{file}: {}", error.message);
    error
}

/// Compiles the selected termination file from a single snapshot.
pub fn compile_snapshot(
    snapshot: &ConfigSnapshot,
    termination_file: &str,
    result_item: &str,
) -> Result<CompiledProgram, CompileError> {
    let manifest = read_config_manifest(&snapshot.manifest_yaml)
        .map_err(|CompileError::Diagnostic(e)| in_file(e, crate::MANIFEST_FILE))?;
    if !manifest
        .terminations
        .iter()
        .any(|term| term.file == termination_file)
    {
        return Err(diagnostic(
            "termination_file",
            format!("not listed in manifest.terminations: {termination_file}"),
        )
        .into());
    }
    let termination = snapshot.termination(termination_file).ok_or_else(|| {
        diagnostic(
            "termination_file",
            format!("missing from config snapshot: {termination_file}"),
        )
    })?;
    let config = prepare(&snapshot.config_yaml).map_err(|e| in_file(e, CONFIG_FILE))?;
    Ok(config
        .compile(&termination.content, result_item)
        .map_err(|e| {
            if e.path == "result_item" {
                e
            } else {
                in_file(e, termination_file)
            }
        })?)
}

/// Validates the config once and each termination against independent compiler
/// state, returning the parsed items on success. Reports failing files and
/// their diagnostics in input order.
pub fn validate_config_files(
    config_yaml: &str,
    terminations: &[TerminationSource],
) -> Result<Vec<ConfigItem>, BatchValidationError> {
    let config = prepare(config_yaml).map_err(|error| BatchValidationError {
        failed_files: vec![CONFIG_FILE.into()],
        diagnostics: vec![error],
    })?;
    let mut failures = BatchValidationError {
        failed_files: Vec::new(),
        diagnostics: Vec::new(),
    };
    for term in terminations {
        let mut arena = Arena::default();
        let result = apply_termination(&mut arena, &config.ids, &term.content)
            .and_then(|_| config.arena.check_reason_limit(Some(&arena)));
        if let Err(error) = result {
            failures.failed_files.push(term.file.clone());
            failures.diagnostics.push(error);
        }
    }
    if failures.failed_files.is_empty() {
        Ok(config.items)
    } else {
        Err(failures)
    }
}

struct PreparedConfig {
    ids: Ids,
    arena: Arena,
    items: Vec<ConfigItem>,
    pools: Vec<Pool>,
    pool_entries: Vec<PoolEntry>,
    item_resolves: Vec<Option<ItemResolve>>,
    rules: Vec<Rule>,
    initial: ActionRange,
    every_draw: ActionRange,
}

fn prepare(text: &str) -> Result<PreparedConfig, CompileDiagnostic> {
    let doc = yaml::parse(text, "config")?;
    prepare_document(doc.root()).map_err(|e| doc.locate(e))
}

fn prepare_document(raw: Value<'_>) -> Result<PreparedConfig, CompileDiagnostic> {
    let config = mapping(raw, "config")?;
    only_fields(
        config,
        "config",
        &[
            "schema_version",
            "items",
            "pools",
            "initial",
            "every_draw",
            "rules",
            "resolve",
            "stages",
        ],
    )?;
    let items = config_items(config, true)?;
    let mut ids = Ids {
        items: items
            .iter()
            .enumerate()
            .map(|(i, item)| (item.id.clone(), i as u32))
            .collect(),
        pools: Default::default(),
    };
    let mut arena = Arena::default();
    let mut rules = Vec::new();
    let stages = config.get("stages");
    let (pools, pool_entries) = if stages.is_present() {
        if config.get("pools").is_present() || config.get("rules").is_present() {
            return Err(diagnostic(
                "config.stages",
                "cannot combine stages with pools or rules",
            ));
        }
        compile_stages(stages, &mut ids, &mut arena, &mut rules)?
    } else {
        compile_pools(config.get("pools"), &mut ids, &mut arena)?
    };
    let item_resolves = compile_resolves(config.get("resolve"), &ids, &mut arena)?;
    let mut graph = CallGraph::new(&pools, &pool_entries, &item_resolves, &arena, &items)?;
    if !stages.is_present() {
        rules = compile_rules(
            config.get("rules"),
            &ids,
            &mut arena,
            &items,
            &item_resolves,
            &mut graph,
        )?;
    }
    let initial = arena.add_actions(&ids, config.get("initial"), "config.initial")?;
    let every_draw = arena.add_actions(&ids, config.get("every_draw"), "config.every_draw")?;
    arena.check_reason_limit(None)?;
    Ok(PreparedConfig {
        ids,
        arena,
        items,
        pools,
        pool_entries,
        item_resolves,
        rules,
        initial,
        every_draw,
    })
}

fn compile_pools(
    raw: Value<'_>,
    ids: &mut Ids,
    arena: &mut Arena,
) -> Result<(Vec<Pool>, Vec<PoolEntry>), CompileDiagnostic> {
    let raw = list(raw, "config.pools")?;
    if raw.len() == 0 {
        return Err(diagnostic("config.pools", "must be non-empty"));
    }
    let mut declarations = Vec::with_capacity(raw.len());
    for (index, node) in raw.enumerate() {
        let path = format!("config.pools[{index}]");
        let pool = mapping(node, &path)?;
        only_fields(pool, &path, &["id", "entries"])?;
        let id = declare_pool(pool.get("id"), ids, &format!("{path}.id"))?;
        declarations.push((id, pool.get("entries")));
    }

    let mut pool_entries = Vec::new();
    let mut pools = Vec::with_capacity(declarations.len());
    for (index, (id, raw)) in declarations.into_iter().enumerate() {
        let path = format!("config.pools[{index}].entries");
        let entries = list(raw, &path)?;
        if entries.len() == 0 {
            return Err(diagnostic(&path, "must be non-empty"));
        }
        let begin = pool_entries.len();
        let mut weighted = None;
        let mut total = 0.0;
        for (entry_index, raw) in entries.enumerate() {
            let entry_path = format!("{path}[{entry_index}]");
            let entry = mapping(raw, &entry_path)?;
            only_fields(entry, &entry_path, &["probability", "weight", "do"])?;
            let is_weight = entry.get("weight").is_present();
            if entry.get("probability").is_present() == is_weight {
                return Err(diagnostic(
                    &entry_path,
                    "must contain exactly one of probability or weight",
                ));
            }
            if weighted.is_some_and(|previous| previous != is_weight) {
                return Err(diagnostic(&entry_path, "cannot mix probability and weight"));
            }
            weighted = Some(is_weight);
            let key = if is_weight { "weight" } else { "probability" };
            let amount = entry
                .get(key)
                .number()
                .filter(|value| value.is_finite() && *value > 0.0)
                .ok_or_else(|| {
                    diagnostic(
                        &format!("{entry_path}.{key}"),
                        "must be a finite positive number",
                    )
                })?;
            total += amount;
            if is_weight && !total.is_finite() {
                return Err(diagnostic(&path, "weight sum must be finite"));
            }
            let actions = arena.add_actions(ids, entry.get("do"), &format!("{entry_path}.do"))?;
            pool_entries.push(PoolEntry {
                threshold: total,
                actions,
            });
        }
        let weighted = weighted.expect("non-empty pool");
        if !weighted && (total - 1.0).abs() > 1e-9 {
            return Err(diagnostic(&path, "probability sum must be 1"));
        }
        let entries = &mut pool_entries[begin..];
        if weighted {
            for entry in entries.iter_mut() {
                entry.threshold /= total;
            }
        }
        entries.last_mut().expect("non-empty pool").threshold = 1.0;
        let mut previous = 0.0;
        for entry in entries {
            if entry.threshold <= previous {
                return Err(diagnostic(&path, "thresholds must strictly increase"));
            }
            previous = entry.threshold;
        }
        pools.push(Pool {
            id: id.into(),
            entries: range(begin, pool_entries.len()),
        });
    }
    Ok((pools, pool_entries))
}

fn declare_pool<'a>(
    value: Value<'a>,
    ids: &mut Ids,
    path: &str,
) -> Result<&'a str, CompileDiagnostic> {
    let id = value
        .string()
        .ok_or_else(|| diagnostic(path, "expected pool id"))?;
    if !is_identifier(id)
        || ids
            .pools
            .insert(id.into(), ids.pools.len() as u32)
            .is_some()
    {
        return Err(diagnostic(
            path,
            format!("invalid or duplicate pool id: {id}"),
        ));
    }
    Ok(id)
}

fn declare_rule(id: &str, seen: &mut HashSet<String>, path: &str) -> Result<(), CompileDiagnostic> {
    if !is_identifier(id) {
        return Err(diagnostic(path, format!("invalid rule id: {id}")));
    }
    if !seen.insert(id.into()) {
        return Err(diagnostic(path, format!("duplicate rule id: {id}")));
    }
    Ok(())
}

fn once(
    arena: &mut Arena,
    id: String,
    item: u32,
    value: i64,
    actions: ActionRange,
    path: &str,
) -> Result<Rule, CompileDiagnostic> {
    let condition = arena.add_node(
        ConditionNode::Check {
            item,
            op: Comparison::Ge,
            value,
            actions,
        },
        path,
    )?;
    Ok(Rule {
        id,
        mode: RuleMode::Once,
        condition,
    })
}

fn compile_stages(
    raw: Value<'_>,
    ids: &mut Ids,
    arena: &mut Arena,
    rules: &mut Vec<Rule>,
) -> Result<(Vec<Pool>, Vec<PoolEntry>), CompileDiagnostic> {
    let rows = list(raw, "config.stages")?;
    let count = rows.len();
    let mut pools = Vec::with_capacity(count);
    let mut entries = Vec::with_capacity(count * 2);
    let mut seen = HashSet::new();
    // Item declarations append one item per row in source order.
    let start = ids.items.len() - count;
    for (index, row) in rows.enumerate() {
        let path = format!("config.stages[{index}]");
        let row = mapping(row, &path)?;
        let last = index + 1 == count;
        only_fields(
            row,
            &path,
            if last {
                &["pool", "item", "chance"]
            } else {
                &["pool", "item", "chance", "rule"]
            },
        )?;
        let id = declare_pool(row.get("pool"), ids, &format!("{path}.pool"))?;
        let chance = row
            .get("chance")
            .number()
            .filter(|&v| v > 0.0 && v <= 1.0)
            .ok_or_else(|| diagnostic(&format!("{path}.chance"), "expected chance in (0, 1]"))?;
        let item = (start + index) as u32;
        let begin = entries.len();
        let hit = arena.actions.len();
        arena.actions.push(Action::AddItem { item, amount: 1 });
        entries.push(PoolEntry {
            threshold: chance,
            actions: range(hit, hit + 1),
        });
        if chance < 1.0 {
            entries.push(PoolEntry {
                threshold: 1.0,
                actions: ActionRange::EMPTY,
            });
        }
        pools.push(Pool {
            id: id.into(),
            entries: range(begin, entries.len()),
        });
        if !last {
            let field = format!("{path}.rule");
            let rule = row
                .get("rule")
                .string()
                .ok_or_else(|| diagnostic(&field, "expected rule id"))?;
            declare_rule(rule, &mut seen, &field)?;
            arena.actions.push(Action::Change {
                pool: (index + 1) as u32,
            });
            rules.push(once(
                arena,
                rule.into(),
                item,
                1,
                range(hit + 1, hit + 2),
                &field,
            )?);
        }
    }
    Ok((pools, entries))
}

fn compile_resolves(
    raw: Value<'_>,
    ids: &Ids,
    arena: &mut Arena,
) -> Result<Vec<Option<ItemResolve>>, CompileDiagnostic> {
    let mut resolves = vec![None; ids.items.len()];
    if !raw.is_present() {
        return Ok(resolves);
    }
    for (index, raw) in list(raw, "config.resolve")?.enumerate() {
        let path = format!("config.resolve[{index}]");
        let row = mapping(raw, &path)?;
        let steps = row.get("steps").is_present();
        only_fields(
            row,
            &path,
            if steps {
                &["item", "keep", "steps"]
            } else {
                &["item", "keep", "batch", "do"]
            },
        )?;
        let id = row.get("item").string().unwrap_or_default();
        let &item = ids
            .items
            .get(id)
            .filter(|&&i| resolves[i as usize].is_none())
            .ok_or_else(|| {
                diagnostic(
                    &format!("{path}.item"),
                    format!("unknown or duplicate resolved item: {id}"),
                )
            })?;
        let retain = safe_integer(row.get("keep").integer(), &format!("{path}.keep"), false)?;
        let begin = arena.actions.len();
        let key = if steps {
            "steps"
        } else {
            let amount = safe_integer(row.get("batch").integer(), &format!("{path}.batch"), true)?;
            arena.actions.push(Action::ReduceItem { item, amount });
            "do"
        };
        let field = format!("{path}.{key}");
        let extra = arena.add_actions(ids, row.get(key), &field)?;
        if !steps && extra.count == 0 {
            return Err(diagnostic(&field, "expected at least one action"));
        }
        let mut reductions = arena.actions[begin..].iter().filter_map(|&a| match a {
            Action::ReduceItem { item, amount } => Some((item, amount)),
            _ => None,
        });
        let Some((_, amount)) = reductions
            .next()
            .filter(|&(target, _)| target == item && reductions.next().is_none())
        else {
            return Err(diagnostic(
                &field,
                format!(
                    "must contain exactly one reduce action for {id} and no other item reductions"
                ),
            ));
        };
        resolves[item as usize] = Some(ItemResolve {
            retain,
            reduce_per_batch: amount as u64,
            actions: range(begin, arena.actions.len()),
        });
    }
    Ok(resolves)
}

fn compile_rules(
    raw: Value<'_>,
    ids: &Ids,
    arena: &mut Arena,
    items: &[ConfigItem],
    resolves: &[Option<ItemResolve>],
    graph: &mut CallGraph,
) -> Result<Vec<Rule>, CompileDiagnostic> {
    let mut rules = Vec::new();
    if !raw.is_present() {
        return Ok(rules);
    }
    let mut seen = HashSet::new();
    // Only implicit milestone names can multiply a source string across rows.
    let mut remaining = crate::YAML_TEXT_LIMIT;
    for (index, raw) in list(raw, "config.rules")?.enumerate() {
        let path = format!("config.rules[{index}]");
        let rule = mapping(raw, &path)?;
        if rule.get("milestones").is_present() {
            only_fields(rule, &path, &["milestones", "awards"])?;
            let name = rule.get("milestones").string().unwrap_or_default();
            let &item = ids.items.get(name).ok_or_else(|| {
                diagnostic(
                    &format!("{path}.milestones"),
                    format!("unknown item id: {name}"),
                )
            })?;
            let awards = list(rule.get("awards"), &format!("{path}.awards"))?;
            if awards.len() == 0 {
                return Err(diagnostic(&format!("{path}.awards"), "must be non-empty"));
            }
            let mut previous = None;
            for (i, row) in awards.enumerate() {
                let path = format!("{path}.awards[{i}]");
                let row = mapping(row, &path)?;
                only_fields(row, &path, &["at", "do", "id"])?;
                let at = safe_integer(row.get("at").integer(), &format!("{path}.at"), false)?;
                if previous.is_some_and(|v| v >= at) {
                    return Err(diagnostic(
                        &format!("{path}.at"),
                        "thresholds must strictly increase",
                    ));
                }
                previous = Some(at);
                let field = format!("{path}.id");
                let id = if row.get("id").is_present() {
                    row.get("id")
                        .string()
                        .ok_or_else(|| diagnostic(&field, "expected rule id"))?
                        .to_owned()
                } else {
                    let suffix = format!("_{at}");
                    remaining = remaining
                        .checked_sub(name.len() + suffix.len())
                        .ok_or_else(|| diagnostic(&path, "generated rule ids exceed 1 MiB"))?;
                    format!("{name}{suffix}")
                };
                declare_rule(&id, &mut seen, &field)?;
                let field = format!("{path}.do");
                let actions = arena.add_actions(ids, row.get("do"), &field)?;
                if actions.count == 0 {
                    return Err(diagnostic(&field, "expected at least one action"));
                }
                rules.push(once(arena, id, item, at, actions, &path)?);
            }
            continue;
        }
        let id = rule.get("id").string().unwrap_or_default();
        declare_rule(id, &mut seen, &format!("{path}.id"))?;
        let mode = match rule.get("mode").string() {
            Some("once") => RuleMode::Once,
            Some("per_draw") => RuleMode::PerDraw,
            Some("repeat") => RuleMode::Repeat,
            _ => return Err(diagnostic(&format!("{path}.mode"), "unsupported mode")),
        };
        let summary = arena.add_condition(ids, rule, &path, false)?;
        if !summary.has_actions {
            return Err(diagnostic(&path, "must contain at least one action"));
        }
        if mode == RuleMode::Repeat {
            let path = if rule.get("tree").is_present() {
                format!("{path}.tree")
            } else {
                path
            };
            graph.repeat_exits(
                arena.condition_nodes[summary.id as usize],
                arena,
                items,
                resolves,
                &path,
            )?;
        }
        rules.push(Rule {
            id: id.into(),
            mode,
            condition: summary.id,
        });
    }
    Ok(rules)
}

fn apply_termination(
    arena: &mut Arena,
    ids: &Ids,
    text: &str,
) -> Result<(u32, Vec<(u32, i64)>), CompileDiagnostic> {
    let doc = yaml::parse(text, "termination")?;
    compile_termination(arena, ids, doc.root()).map_err(|e| doc.locate(e))
}

fn compile_termination(
    arena: &mut Arena,
    ids: &Ids,
    raw: Value<'_>,
) -> Result<(u32, Vec<(u32, i64)>), CompileDiagnostic> {
    let term = mapping(raw, "termination")?;
    only_fields(term, "termination", &["keep", "finish"])?;
    let mut retained = Vec::new();
    if term.get("keep").is_present() {
        for (id, count) in mapping(term.get("keep"), "termination.keep")?.entries() {
            let path = format!("termination.keep.{id}");
            let &item = ids
                .items
                .get(id)
                .ok_or_else(|| diagnostic(&path, format!("unknown retained item: {id}")))?;
            retained.push((item, safe_integer(count.integer(), &path, false)?));
        }
    }
    let path = "termination.finish";
    let rule = mapping(term.get("finish"), path)?;
    let summary = arena.add_condition(ids, rule, path, true)?;
    if !summary.every_path_terminates {
        return Err(diagnostic(
            "termination.finish.tree",
            "every termination path must contain a terminate action",
        ));
    }
    Ok((summary.id, retained))
}

impl PreparedConfig {
    fn compile(
        mut self,
        termination: &str,
        result_item: &str,
    ) -> Result<CompiledProgram, CompileDiagnostic> {
        let (termination_condition, retained_items) =
            apply_termination(&mut self.arena, &self.ids, termination)?;
        self.arena.check_reason_limit(None)?;
        if !is_identifier(result_item) {
            return Err(diagnostic("result_item", "must be an item id"));
        }
        let &result_item =
            self.ids.items.get(result_item).ok_or_else(|| {
                diagnostic("result_item", format!("unknown item id: {result_item}"))
            })?;
        for (item, count) in retained_items {
            if let Some(resolve) = &mut self.item_resolves[item as usize] {
                resolve.retain = resolve.retain.max(count);
            }
        }
        let reasons = self.arena.sort_reasons();
        let parts = CompiledProgramParts {
            result_item,
            items: self.items,
            reasons,
            actions: self.arena.actions,
            pools: self.pools,
            pool_entries: self.pool_entries,
            rules: self.rules,
            condition_nodes: self.arena.condition_nodes,
            condition_children: self.arena.condition_children,
            item_resolves: self.item_resolves,
            initial: self.initial,
            every_draw: self.every_draw,
            termination_condition,
        };
        CompiledProgram::try_from_parts(parts).map_err(|error| match error {
            crate::ProgramInvariantError::InvalidField { field, message } => {
                diagnostic(field, message)
            }
            crate::ProgramInvariantError::InvalidEntry {
                table,
                index,
                message,
            } => diagnostic(&format!("{table}[{index}]"), message),
        })
    }
}

struct CallGraph {
    pool_count: usize,
    edges: Vec<Vec<usize>>,
    direct_writes: Vec<HashSet<u32>>,
    memo: HashMap<(u32, usize), bool>,
}

fn called_node(
    action: Action,
    pool_count: usize,
    resolves: &[Option<ItemResolve>],
) -> Option<usize> {
    match action {
        Action::Draw { pool } => Some(pool as usize),
        Action::AddItem { item, .. } | Action::SetItem { item, .. }
            if resolves[item as usize].is_some() =>
        {
            Some(pool_count + item as usize)
        }
        _ => None,
    }
}

fn written_item(action: Action) -> Option<u32> {
    match action {
        Action::AddItem { item, .. }
        | Action::ReduceItem { item, .. }
        | Action::SetItem { item, .. } => Some(item),
        _ => None,
    }
}

impl CallGraph {
    fn new(
        pools: &[Pool],
        pool_entries: &[PoolEntry],
        resolves: &[Option<ItemResolve>],
        arena: &Arena,
        items: &[ConfigItem],
    ) -> Result<Self, CompileDiagnostic> {
        let pool_count = pools.len();
        let node_count = pool_count + items.len();
        let mut edges = vec![Vec::new(); node_count];
        let mut edge_seen = vec![HashSet::new(); node_count];
        let mut direct_writes = vec![HashSet::new(); node_count];
        let mut visit_range = |node: usize, actions: ActionRange| {
            for &action in actions.get(&arena.actions).expect("action range") {
                if matches!(action, Action::Terminate { .. }) {
                    break;
                }
                if let Some(item) = written_item(action) {
                    direct_writes[node].insert(item);
                }
                if let Some(target) = called_node(action, pool_count, resolves) {
                    if edge_seen[node].insert(target) {
                        edges[node].push(target);
                    }
                }
            }
        };
        for (node, pool) in pools.iter().enumerate() {
            for entry in pool.entries.get(pool_entries).expect("pool entry range") {
                visit_range(node, entry.actions);
            }
        }
        for (item, resolve) in resolves.iter().enumerate() {
            if let Some(resolve) = resolve {
                visit_range(pool_count + item, resolve.actions);
            }
        }
        check_cycles(&edges, pools, items)?;
        Ok(Self {
            pool_count,
            edges,
            direct_writes,
            memo: HashMap::new(),
        })
    }

    fn repeat_exits(
        &mut self,
        condition: ConditionNode,
        arena: &Arena,
        items: &[ConfigItem],
        resolves: &[Option<ItemResolve>],
        path: &str,
    ) -> Result<(), CompileDiagnostic> {
        let ConditionNode::Check {
            item,
            op,
            value,
            actions,
        } = condition
        else {
            return Err(diagnostic(path, "repeat condition must be a single check"));
        };
        let actions = actions.get(&arena.actions).expect("action range");
        if actions
            .iter()
            .any(|action| matches!(action, Action::Terminate { .. }))
        {
            return Ok(());
        }
        let path = format!("{path}.do");
        let pool_count = self.pool_count;
        for target in actions
            .iter()
            .filter_map(|&action| called_node(action, pool_count, resolves))
        {
            if self.nested_writes(item, target) {
                return Err(diagnostic(
                    &path,
                    format!(
                        "nested pool or item resolver may write checked item: {}",
                        items[item as usize].id
                    ),
                ));
            }
        }
        let mut writes = actions
            .iter()
            .copied()
            .filter(|&action| written_item(action) == Some(item));
        let Some(write) = writes.next().filter(|_| writes.next().is_none()) else {
            return Err(diagnostic(&path, "must write checked item exactly once"));
        };
        let exits = match write {
            Action::SetItem { amount, .. } => !match op {
                Comparison::Eq => amount == value,
                Comparison::Ne => amount != value,
                Comparison::Lt => amount < value,
                Comparison::Le => amount <= value,
                Comparison::Gt => amount > value,
                Comparison::Ge => amount >= value,
            },
            Action::AddItem { .. } => {
                matches!(op, Comparison::Le | Comparison::Lt | Comparison::Eq)
            }
            Action::ReduceItem { .. } => {
                matches!(op, Comparison::Ge | Comparison::Gt | Comparison::Eq)
            }
            _ => unreachable!("only item writes are selected"),
        };
        if exits {
            Ok(())
        } else {
            Err(diagnostic(
                &path,
                "the checked item write does not make the condition false",
            ))
        }
    }

    fn nested_writes(&mut self, item: u32, start: usize) -> bool {
        if let Some(&cached) = self.memo.get(&(item, start)) {
            return cached;
        }
        let mut stack = vec![(start, 0usize)];
        while let Some((node, next_edge)) = stack.last_mut() {
            let node = *node;
            if self.memo.contains_key(&(item, node)) {
                stack.pop();
                continue;
            }
            if self.direct_writes[node].contains(&item) {
                self.memo.insert((item, node), true);
                stack.pop();
                continue;
            }
            if *next_edge < self.edges[node].len() {
                let target = self.edges[node][*next_edge];
                match self.memo.get(&(item, target)) {
                    Some(&true) => {
                        self.memo.insert((item, node), true);
                        stack.pop();
                    }
                    Some(&false) => {
                        *next_edge += 1;
                    }
                    None => stack.push((target, 0)),
                }
            } else {
                self.memo.insert((item, node), false);
                stack.pop();
            }
        }
        self.memo[&(item, start)]
    }
}

fn check_cycles(
    edges: &[Vec<usize>],
    pools: &[Pool],
    items: &[ConfigItem],
) -> Result<(), CompileDiagnostic> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Visit {
        Unseen,
        Active,
        Complete,
    }

    let mut visits = vec![Visit::Unseen; edges.len()];
    let mut stack = Vec::new();
    for start in 0..edges.len() {
        if visits[start] != Visit::Unseen {
            continue;
        }
        visits[start] = Visit::Active;
        stack.push((start, edges[start].iter()));
        while let Some((node, targets)) = stack.last_mut() {
            let Some(&target) = targets.next() else {
                visits[*node] = Visit::Complete;
                stack.pop();
                continue;
            };
            match visits[target] {
                Visit::Complete => {}
                Visit::Unseen => {
                    visits[target] = Visit::Active;
                    stack.push((target, edges[target].iter()));
                }
                Visit::Active => {
                    let first = stack
                        .iter()
                        .position(|(node, _)| *node == target)
                        .expect("active node");
                    let cycle = stack[first..]
                        .iter()
                        .map(|&(node, _)| node)
                        .chain([target])
                        .map(|node| match pools.get(node) {
                            Some(pool) => format!("pool {}", pool.id),
                            None => format!("resolve {}", items[node - pools.len()].id),
                        })
                        .collect::<Vec<_>>()
                        .join(" -> ");
                    return Err(diagnostic(
                        "config",
                        format!("synchronous action cycle: {cycle}"),
                    ));
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_graph_stores_each_caller_and_writer_once() {
        let mut arena = Arena::default();
        let actions = [
            Action::Draw { pool: 2 },
            Action::AddItem { item: 0, amount: 1 },
        ];
        arena.actions = actions.repeat(1024);
        let repeated_end = arena.actions.len();
        arena.actions.extend(actions);
        let main_end = arena.actions.len();
        arena.actions.extend(actions);
        let entries = [
            range(0, repeated_end),
            range(repeated_end, main_end),
            range(main_end, arena.actions.len()),
        ]
        .map(|actions| PoolEntry {
            threshold: 1.0,
            actions,
        });
        let pools = [
            Pool {
                id: "main".into(),
                entries: range(0, 2),
            },
            Pool {
                id: "side".into(),
                entries: range(2, 3),
            },
            Pool {
                id: "nested".into(),
                entries: ActionRange::EMPTY,
            },
        ];
        let items = [ConfigItem {
            id: "target".into(),
            name: "Target".into(),
        }];
        let graph = CallGraph::new(&pools, &entries, &[None], &arena, &items).unwrap();
        assert_eq!(graph.edges[0], [2]);
        assert_eq!(graph.edges[1], [2]);
        assert!(graph.direct_writes[0].contains(&0));
        assert!(graph.direct_writes[1].contains(&0));
        assert_eq!(graph.direct_writes[0].len(), 1);
    }
}
