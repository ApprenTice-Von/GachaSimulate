use gachasimulate_config::{
    compile_snapshot, compile_yaml, read_config_items, read_config_manifest, validate_config_files,
    Action, CompileDiagnostic, CompileError, CompiledProgram, ConditionNode, ConfigSnapshot,
    RuleMode, TerminationSource, MAX_CONDITION_DEPTH, YAML_TEXT_LIMIT,
};
use serde_json::{json, Value};

const CONFIG: &str = "schema_version: 3
items: [draw_count, target, token]
pools:
- id: main
  entries:
  - probability: 1
    do: target += 1
every_draw: draw_count += 1
";
const TERMINATION: &str = "keep: {}
finish:
  tree:
    check: target >= 1
    do: terminate done
";
const MANIFEST: &str = "id: test
name: Test
description: Test config
terminations:
- file: termination.yaml
  name: Done
";

fn compile(config: &str, termination: &str) -> Result<CompiledProgram, CompileError> {
    compile_yaml(config, termination, MANIFEST, "draw_count")
}

fn rejected<T: std::fmt::Debug>(
    result: Result<T, CompileError>,
    path: &str,
    message: &str,
) -> CompileDiagnostic {
    let CompileError::Diagnostic(error) = result.unwrap_err();
    assert_eq!(error.path, path, "{error}");
    assert!(error.message.contains(message), "{error}");
    error
}

#[test]
fn parses_strict_single_documents_and_utf8_limits() {
    for (source, message) in [
        ("items: [a]\nitems: [b]\n", "duplicate schema field: items"),
        ("items: &list [a]\ncopy: *list\n", "alias"),
        ("items: *undefined\n", "alias"),
        ("items: [a]\n---\nitems: [b]\n", "single YAML document"),
        ("items: [a\n", ""),
        ("[a, b]\n", "must be a mapping"),
        ("", "must be a mapping"),
        ("items: [{id: \"\\uD800\"}]\n", ""),
        ("items: [{id: \"\\uDC00\"}]\n", ""),
        ("items: [a]\n\0ignored\n", ""),
    ] {
        rejected(read_config_items(source), "config", message);
    }
    let items =
        read_config_items("---\nitems: &list [draw_count, {target: 目标}, {emoji: 😀}]\n...\n")
            .unwrap();
    assert_eq!(items[0].id, items[0].name);
    assert_eq!(items[1].name, "目标");
    assert_eq!(items[2].name, "😀");

    let padded = |source: &str| {
        format!(
            "{source}#{}",
            "x".repeat(YAML_TEXT_LIMIT - source.len() - 1)
        )
    };
    let config = padded(CONFIG);
    let termination = padded(TERMINATION);
    let manifest = padded(MANIFEST);
    compile_yaml(&config, &termination, &manifest, "draw_count").unwrap();
    validate_config_files(&config, &[term("max.yaml", &termination)]).unwrap();
    rejected(read_config_items(&format!("{config}界")), "config", "1 MiB");
    rejected(
        compile(CONFIG, &format!("{termination}界")),
        "termination",
        "1 MiB",
    );
    rejected(
        read_config_manifest(&format!("{manifest}界")),
        "manifest",
        "1 MiB",
    );
    let oversized = validate_config_files(CONFIG, &[term("max.yaml", &format!("{termination}界"))])
        .unwrap_err();
    assert_eq!(oversized.failed_files, ["max.yaml"]);
    assert_eq!(oversized.diagnostics[0].path, "termination");
    assert_eq!(
        validate_config_files(&format!("{config}界"), &[])
            .unwrap_err()
            .failed_files,
        ["config.yaml"],
    );
}

#[test]
fn bounds_total_expanded_tag_bytes_for_scalars_and_collections() {
    let namespace = "tag:example.com,2026:";
    let prefix = format!(
        "{namespace}{}",
        "x".repeat(YAML_TEXT_LIMIT / 8 - namespace.len() - 1)
    );
    let mut source = format!("%TAG !long! {prefix}\n---\n{MANIFEST}metadata:\n");
    let tagged_nodes = [
        "- !long!x scalar\n",
        "- !long!x [1]\n",
        "- !long!x {a: 1}\n",
    ];
    for tagged in tagged_nodes.iter().cycle().take(8) {
        source.push_str(tagged);
    }
    // Eight expansions consume exactly the budget, though the source is much smaller.
    assert!(source.len() < YAML_TEXT_LIMIT / 4);
    read_config_manifest(&source).unwrap();
    for tagged in tagged_nodes {
        rejected(
            read_config_manifest(&format!("{source}{tagged}")),
            "manifest",
            "expanded YAML tags exceed 1 MiB",
        );
    }
}

#[test]
fn accepts_yaml_1_2_and_rejects_other_version_directives() {
    compile(&format!("%YAML 1.2\n---\n{CONFIG}"), TERMINATION).unwrap();
    for version in ["1.1", "1.3"] {
        rejected(
            compile(&format!("%YAML {version}\n---\n{CONFIG}"), TERMINATION),
            "config",
            &format!("unsupported YAML version {version}"),
        );
    }
}

#[test]
fn validates_effective_schema_keys() {
    let manifest = MANIFEST.replace("name: Test", "!custom name: First\nname: Second");
    rejected(
        read_config_manifest(&manifest),
        "manifest",
        "duplicate schema field: name",
    );
    let config = CONFIG.replace("items:", "!custom items: [other]\nitems:");
    rejected(
        compile(&config, TERMINATION),
        "config",
        "duplicate schema field: items",
    );
    rejected(
        read_config_items("items: [target]\n!custom unused: First\nunused: Second\n"),
        "config",
        "duplicate schema field: unused",
    );
    rejected(
        read_config_items("items: [{!!binary SGVsbG8: Hello}]"),
        "config.items[0]",
        "keys must be strings",
    );
    rejected(
        read_config_items("items: [{1: One}]"),
        "config.items[0]",
        "keys must be strings",
    );
    rejected(
        read_config_items("items: [{true: Lucky}]"),
        "config.items[0]",
        "keys must be strings",
    );
    let quoted_bool_key_items = read_config_items("items: [{'true': Lucky}]").unwrap();
    assert_eq!(quoted_bool_key_items[0].id, "true");
    assert_eq!(quoted_bool_key_items[0].name, "Lucky");
}

#[test]
fn rejects_non_string_yaml_tags_in_schema_strings() {
    for (tag, text) in [
        ("!!binary", "SGVsbG8="),
        ("!!timestamp", "2026-01-01"),
        ("!!set", "set"),
        ("!!omap", "ordered map"),
        ("!!pairs", "pairs"),
        ("!!merge", "<<"),
    ] {
        let scalar = format!("{tag} {text}");
        rejected(
            read_config_manifest(&MANIFEST.replace("name: Test", &format!("name: {scalar}"))),
            "manifest.name",
            "must be a non-empty string",
        );
        rejected(
            read_config_items(&format!("items: [{{target: {scalar}}}]")),
            "config.items[0]",
            "name must be a non-empty string",
        );
    }
    rejected(
        read_config_items(
            "%TAG !std! tag:yaml.org,2002:time\n---\nitems: [{target: !std!stamp 2026-01-01}]",
        ),
        "config.items[0]",
        "name must be a non-empty string",
    );
    let items = read_config_items("items: [{a: !!str 12}, {b: !custom 34}]").unwrap();
    assert_eq!(items[0].name, "12");
    assert_eq!(items[1].name, "34");
}

#[test]
fn validates_schema_items_manifest_and_result_item() {
    for bad in ["1", "2", "true", "3.0", "3e0", "3.5", "\"3\"", "null", "[]"] {
        let config = CONFIG.replace("schema_version: 3", &format!("schema_version: {bad}"));
        rejected(
            compile(&config, TERMINATION),
            "config.schema_version",
            "must be 3",
        );
    }
    for good in ["0x3", "0o3", "+03", "!!int '3'"] {
        let config = CONFIG.replace("schema_version: 3", &format!("schema_version: {good}"));
        compile(&config, TERMINATION).unwrap();
    }
    for (items, path, message) in [
        ("[]", "config.items", "non-empty"),
        ("[bad-id]", "config.items[0]", "invalid item id"),
        ("[same, same]", "config.items[1]", "duplicate item id: same"),
        (
            "[{valid: ''}]",
            "config.items[0]",
            "name must be a non-empty string",
        ),
        (
            "[{valid: false}]",
            "config.items[0]",
            "name must be a non-empty string",
        ),
        ("[{a: A, b: B}]", "config.items[0]", "single-key"),
        ("[false]", "config.items[0]", "must be a mapping"),
    ] {
        rejected(read_config_items(&format!("items: {items}")), path, message);
    }
    let program = compile_yaml(CONFIG, TERMINATION, MANIFEST, "target").unwrap();
    assert_eq!(program.result_item(), 1);
    assert_eq!(program.items()[1].name, "target");
    rejected(
        compile_yaml(CONFIG, TERMINATION, MANIFEST, "missing"),
        "result_item",
        "unknown item id",
    );
    rejected(
        compile_yaml(CONFIG, TERMINATION, MANIFEST, "1target"),
        "result_item",
        "must be an item id",
    );
    for (source, path) in [
        ("", "manifest"),
        ("id: invalid\n", "manifest.name"),
        ("metrics: [draw]\n", "manifest.metrics"),
        ("result_item: target\n", "manifest.result_item"),
        (&MANIFEST.replace("id: test\n", ""), "manifest.id"),
        (&MANIFEST.replace("id: test", "id: bad.id"), "manifest.id"),
        (
            &MANIFEST.replace("name: Test", "name: '  '"),
            "manifest.name",
        ),
        (
            &MANIFEST.replace("description: Test config", "description: true"),
            "manifest.description",
        ),
        (
            &MANIFEST.replace("description: Test config\n", ""),
            "manifest.description",
        ),
        (
            "id: test\nname: Test\ndescription: ''\nterminations: []",
            "manifest.terminations",
        ),
        (
            &MANIFEST.replace("termination.yaml", "nested/done.yaml"),
            "manifest.terminations[0].file",
        ),
        (
            &MANIFEST.replace("termination.yaml", "nested\\done.yaml"),
            "manifest.terminations[0].file",
        ),
        (
            &MANIFEST.replace("termination.yaml", "''"),
            "manifest.terminations[0].file",
        ),
        (
            &MANIFEST.replace("name: Done", "name: ''"),
            "manifest.terminations[0].name",
        ),
        (
            &format!("{MANIFEST}  extra: true\n"),
            "manifest.terminations[0].extra",
        ),
    ] {
        rejected(
            compile_yaml(CONFIG, TERMINATION, source, "draw_count"),
            path,
            "",
        );
    }
}

#[test]
fn accepts_metadata_without_interpreting_its_values() {
    let expected = read_config_manifest(MANIFEST).unwrap();
    for metadata in [
        "metadata: null\n",
        "metadata: {source: example, cost: {draw: 160}}\n",
        "metadata:\n  ? [left, {right: 1234567890123456789012345678901234567890}]\n  : !custom [1.0e+400, .inf]\n",
    ] {
        let source = format!("{metadata}{MANIFEST}");
        assert_eq!(read_config_manifest(&source).unwrap(), expected);
        compile_yaml(CONFIG, TERMINATION, &source, "draw_count").unwrap();
    }
    rejected(
        read_config_manifest(&format!("metadata: null\n{MANIFEST}metadata: {{}}\n")),
        "manifest",
        "duplicate schema field: metadata",
    );
    rejected(
        read_config_manifest(&format!("{MANIFEST}metadata: [unclosed\n")),
        "manifest",
        "",
    );
    rejected(
        read_config_manifest(&format!("{MANIFEST}metadata: [&value 1, *value]\n")),
        "manifest",
        "alias",
    );
}

fn pool(entries: &str) -> String {
    format!(
        "schema_version: 3\nitems: [draw_count, target]\npools:\n- id: main\n  entries:\n{entries}"
    )
}

#[test]
fn normalizes_pool_thresholds_and_rejects_invalid_weights_and_shapes() {
    let path = "config.pools[0].entries";
    for (entries, expected) in [
        ("  - weight: 8e307\n  - weight: 8e307\n", vec![0.5, 1.0]),
        ("  - weight: 0x2\n  - weight: 0o6\n", vec![0.25, 1.0]),
        (
            "  - probability: .3\n  - probability: 0.6999999999\n",
            vec![0.3, 1.0],
        ),
    ] {
        let program = compile(&pool(entries), TERMINATION).unwrap();
        assert_eq!(
            program
                .pool_entries()
                .iter()
                .map(|e| e.threshold)
                .collect::<Vec<_>>(),
            expected
        );
    }
    for (entries, error_path, message) in [
        (
            "  - probability: .3\n  - probability: .6\n",
            path,
            "probability sum must be 1",
        ),
        (
            "  - weight: 1e308\n  - weight: 1e308\n",
            path,
            "weight sum must be finite",
        ),
        (
            "  - weight: 1\n  - weight: 1e-300\n",
            path,
            "thresholds must strictly increase",
        ),
        (
            "  - weight: 1e-300\n  - weight: 1e300\n",
            path,
            "thresholds must strictly increase",
        ),
        (
            "  - probability: 1\n  - probability: 1e-12\n",
            path,
            "thresholds must strictly increase",
        ),
        (
            "  - weight: 1\n  - probability: 1\n",
            "config.pools[0].entries[1]",
            "cannot mix",
        ),
        (
            "  - weight: 1\n    probability: 1\n",
            "config.pools[0].entries[0]",
            "exactly one",
        ),
        (
            "  - do: null\n",
            "config.pools[0].entries[0]",
            "exactly one",
        ),
        (
            "  - weight: 1\n    extra: 4\n",
            "config.pools[0].entries[0].extra",
            "unsupported field",
        ),
    ] {
        let config = pool(entries);
        rejected(compile(&config, TERMINATION), error_path, message);
        assert_eq!(
            validate_config_files(&config, &[])
                .unwrap_err()
                .failed_files,
            ["config.yaml"]
        );
    }
    for number in ["0", "-1", "false", "'1'", ".inf", ".nan", "1.0e400"] {
        rejected(
            compile(&pool(&format!("  - weight: {number}\n")), TERMINATION),
            "config.pools[0].entries[0].weight",
            "finite positive number",
        );
    }
    for (pools, path) in [
        ("[]", "config.pools"),
        ("[{id: main, entries: []}]", "config.pools[0].entries"),
        (
            "[{id: main, entries: [{weight: 1}]}, {id: main, entries: [{weight: 1}]}]",
            "config.pools[1].id",
        ),
        (
            "[{id: bad-id, entries: [{weight: 1}]}]",
            "config.pools[0].id",
        ),
    ] {
        let config = format!("schema_version: 3\nitems: [draw_count, target]\npools: {pools}");
        rejected(compile(&config, TERMINATION), path, "");
    }
}

#[test]
fn retains_maximum_for_resolved_items_and_checks_integer_boundaries() {
    let config = format!(
        "{CONFIG}resolve:
- item: target
  keep: 4294967296
  steps: target -= 9007199254740991
"
    );
    let retained = TERMINATION.replace("{}", "{target: 9007199254740991, token: 3}");
    let program = compile(&config, &retained).unwrap();
    let resolve = program.item_resolves()[1].unwrap();
    assert_eq!(resolve.retain, 9_007_199_254_740_991);
    assert_eq!(resolve.reduce_per_batch, 9_007_199_254_740_991);
    assert!(program.item_resolves()[2].is_none());
    assert_eq!(
        compile(&config, TERMINATION).unwrap().item_resolves()[1]
            .unwrap()
            .retain,
        4_294_967_296
    );
    for count in ["true", "1.5", "-1", "'1'", "9007199254740992"] {
        rejected(
            compile(&config.replace("4294967296", count), TERMINATION),
            "config.resolve[0].keep",
            "safe integer",
        );
        rejected(
            compile(
                &config,
                &TERMINATION.replace("{}", &format!("{{token: {count}}}")),
            ),
            "termination.keep.token",
            "safe integer",
        );
    }
    for raw in [
        "null",
        "[]",
        "[target += 1]",
        "[target -= 1, token -= 1]",
        "[target -= 1, target -= 1]",
    ] {
        let bad = config.replace("target -= 9007199254740991", raw);
        rejected(
            compile(&bad, TERMINATION),
            "config.resolve[0].steps",
            "exactly one reduce action",
        );
    }
    let duplicate = format!("{config}- {{item: target, keep: 0, steps: target -= 1}}\n");
    rejected(
        compile(&duplicate, TERMINATION),
        "config.resolve[1].item",
        "unknown or duplicate resolved item",
    );
    rejected(
        compile(CONFIG, &TERMINATION.replace("{}", "{missing: 1}")),
        "termination.keep.missing",
        "unknown retained item",
    );
    rejected(
        compile(CONFIG, &TERMINATION.replace("{}", "{token: 1, token: 2}")),
        "termination.keep",
        "duplicate schema field",
    );
    rejected(
        compile(CONFIG, &format!("{TERMINATION}schema_version: 3")),
        "termination.schema_version",
        "unsupported field",
    );
    compile(CONFIG, &TERMINATION.replace("keep: {}\n", "")).unwrap();
}

fn action_sources(action: &str) -> Vec<(String, String, &'static str)> {
    let base = json!({
        "schema_version": 3,
        "items": ["draw_count", "target", "token"],
        "pools": [{"id":"main","entries":[{"probability":1}]},{"id":"auxiliary","entries":[{"probability":1}]}]
    });
    let mut cases = Vec::new();
    for (pointer, value, path) in [
        ("/initial", json!(action), "config.initial[0]"),
        ("/every_draw", json!([action]), "config.every_draw[0]"),
        (
            "/pools/0/entries/0/do",
            json!(action),
            "config.pools[0].entries[0].do[0]",
        ),
        (
            "/resolve",
            json!([{"item":"token", "keep":0, "steps":["token -= 1", action]}]),
            "config.resolve[0].steps[1]",
        ),
        (
            "/rules",
            json!([{"id":"r","mode":"once","tree":{"check":"draw_count >= 1","do":action}}]),
            "config.rules[0].tree.do[0]",
        ),
        (
            "/rules",
            json!([{"id":"r","mode":"repeat","tree":{"check":"draw_count >= 1","do":[action, "draw_count -= 1"]}}]),
            "config.rules[0].tree.do[0]",
        ),
    ] {
        let mut configured = base.clone();
        let (parent, key) = pointer.rsplit_once('/').unwrap();
        configured.pointer_mut(parent).unwrap()[key] = value;
        cases.push((configured.to_string(), TERMINATION.into(), path));
    }
    let termination = json!({"finish": {
        "tree": {"check":"target >= 1", "do":[action, "terminate done"]}
    }});
    cases.push((
        base.to_string(),
        termination.to_string(),
        "termination.finish.tree.do[0]",
    ));
    cases
}

#[test]
fn shares_command_whitespace_parsing_and_checks_action_and_condition_references() {
    for (command, target) in [
        ("draw", "auxiliary"),
        ("change", "auxiliary"),
        ("terminate", "done"),
    ] {
        for separator in [" ", "  ", "\t", "\n"] {
            for (config, termination, path) in
                action_sources(&format!("{command}{separator}{target}"))
            {
                if separator.starts_with(' ') {
                    compile(&config, &termination).unwrap();
                } else {
                    rejected(compile(&config, &termination), path, "unsupported action");
                }
            }
        }
    }
    for (action, path, message) in [
        ("target += 0", "config.initial[0]", "positive safe integer"),
        ("target -= 0", "config.initial[0]", "positive safe integer"),
        (
            "target = 9007199254740992",
            "config.initial[0]",
            "non-negative safe integer",
        ),
        ("target = -1", "config.initial[0]", "unsupported action"),
        ("target = 1.0", "config.initial[0]", "unsupported action"),
        (
            "missing += 1",
            "config.initial[0]",
            "unknown item id: missing",
        ),
        (
            "draw missing",
            "config.initial[0]",
            "unknown pool id: missing",
        ),
        (
            "change missing",
            "config.initial[0]",
            "unknown pool id: missing",
        ),
        ("terminate   ", "config.initial[0]", "unsupported action"),
    ] {
        rejected(
            compile(&format!("{CONFIG}initial: {}", json!(action)), TERMINATION),
            path,
            message,
        );
    }
    let valid = compile(
        &format!(
            "{CONFIG}initial: {}",
            json!(["target\t=\t000", "draw_count += 1"])
        ),
        TERMINATION,
    )
    .unwrap();
    assert_eq!(
        valid.initial().get(valid.actions()).unwrap(),
        [
            Action::SetItem { item: 1, amount: 0 },
            Action::AddItem { item: 0, amount: 1 },
        ]
    );
    for (check, message) in [
        ("missing >= 1", "unknown item id"),
        ("target >= -1", "unsupported condition"),
        ("target > 1.0", "unsupported condition"),
        ("target == draw_count", "unsupported condition"),
        ("target >= 9007199254740992", "safe integer"),
    ] {
        rejected(
            compile(CONFIG, &TERMINATION.replace("target >= 1", check)),
            "termination.finish.tree.check",
            message,
        );
    }
    rejected(
        compile(
            &format!("{CONFIG}initial: [target = 0, false]"),
            TERMINATION,
        ),
        "config.initial[1]",
        "must be an action string",
    );
}

fn termination_with(condition: Value) -> String {
    json!({"finish": {"tree": condition}}).to_string()
}

#[test]
fn keeps_children_contiguous_and_checks_every_termination_path() {
    let stop = json!({"check":"target >= 1", "do":"terminate done"});
    let empty = json!({"check":"draw_count >= 1"});
    for op in ["all", "any"] {
        let parent = json!({(op):[empty, stop]});
        let result = compile(CONFIG, &termination_with(parent.clone()));
        if op == "all" {
            result.unwrap();
        } else {
            rejected(result, "termination.finish.tree", "every termination path");
        }
        let root = json!({"do":"terminate parent","any":[parent, stop]});
        let p = compile(CONFIG, &termination_with(root)).unwrap();
        let ConditionNode::Logic {
            children, actions, ..
        } = p.condition_nodes()[p.termination_condition() as usize]
        else {
            panic!("root is a logic node");
        };
        assert_eq!(
            actions.get(p.actions()).unwrap(),
            [Action::Terminate { reason: 1 }]
        );
        let direct = children.get(p.condition_children()).unwrap();
        let ConditionNode::Logic { children, .. } = p.condition_nodes()[direct[0] as usize] else {
            panic!("first child is a logic node");
        };
        assert!(matches!(
            p.condition_nodes()[direct[1] as usize],
            ConditionNode::Check { .. }
        ));
        for &child in children.get(p.condition_children()).unwrap() {
            assert!(matches!(
                p.condition_nodes()[child as usize],
                ConditionNode::Check { .. }
            ));
        }
    }
    for (node, path, message) in [
        (
            json!({"check":"target > 0", "all":[stop]}),
            ".all",
            "unsupported field",
        ),
        (json!({"any":[]}), ".any", "must be non-empty"),
        (json!({"xor":[stop]}), ".xor", "unsupported field"),
        (
            json!({"check":true}),
            ".check",
            "must be a condition string",
        ),
        (
            json!({"check":"target > 0", "do":"draw main"}),
            "",
            "every termination path",
        ),
    ] {
        rejected(
            compile(CONFIG, &termination_with(node)),
            &format!("termination.finish.tree{path}"),
            message,
        );
    }
}

fn deep_termination(depth: usize, flow: bool) -> String {
    let mut source = "finish:\n  tree:".to_string();
    if flow {
        source.push(' ');
        source.push_str(&"{all: [".repeat(depth - 1));
        source.push_str("{check: target >= 1, do: terminate done}");
        source.push_str(&"]}".repeat(depth - 1));
    } else {
        source.push('\n');
        for level in 0..depth - 1 {
            let pad = " ".repeat(4 + level * 2);
            source.push_str(&format!("{pad}all:\n{pad}-\n"));
        }
        let pad = " ".repeat(4 + (depth - 1) * 2);
        source.push_str(&format!(
            "{pad}check: target >= 1\n{pad}do: terminate done\n"
        ));
    }
    source
}

#[test]
fn bounds_condition_depth_in_block_and_flow_yaml() {
    for flow in [false, true] {
        let term = deep_termination(MAX_CONDITION_DEPTH, flow);
        let program = compile(CONFIG, &term).unwrap();
        assert_eq!(program.condition_nodes().len(), MAX_CONDITION_DEPTH);
        let term = deep_termination(MAX_CONDITION_DEPTH + 1, flow);
        let error = compile(CONFIG, &term).unwrap_err().to_string();
        assert!(error.contains("condition depth exceeds 256"), "{error}");
    }
}

fn repeat(condition: &str) -> String {
    format!("rules:\n- id: r\n  mode: repeat\n  tree: {condition}\n")
}

#[test]
fn proves_repeat_exits_and_rule_modes() {
    for (check, action) in [
        (">= 1", "-= 1"),
        ("> 1", "-= 1"),
        ("<= 1", "+= 1"),
        ("< 1", "+= 1"),
        ("== 1", "+= 1"),
        ("== 1", "-= 1"),
        ("!= 1", "= 1"),
        (">= 1", "= 0"),
    ] {
        let condition = format!("{{check: target {check}, do: target {action}}}");
        compile(&format!("{CONFIG}{}", repeat(&condition)), TERMINATION).unwrap();
    }
    for (condition, message, suffix) in [
        (
            "{check: target >= 1, do: draw_count += 1}",
            "write checked item exactly once",
            ".do",
        ),
        (
            "{check: target >= 1, do: target += 1}",
            "does not make the condition false",
            ".do",
        ),
        (
            "{check: target != 1, do: target += 1}",
            "does not make the condition false",
            ".do",
        ),
        (
            "{check: target >= 1, do: [target -= 1, target -= 1]}",
            "write checked item exactly once",
            ".do",
        ),
        (
            "{all: [{check: target >= 1, do: target -= 1}]}",
            "single check",
            "",
        ),
    ] {
        rejected(
            compile(&format!("{CONFIG}{}", repeat(condition)), TERMINATION),
            &format!("config.rules[0].tree{suffix}"),
            message,
        );
    }
    let modes = "rules:
- {id: a, mode: once, tree: {check: target >= 1, do: target += 1}}
- {id: b, mode: per_draw, tree: {check: target >= 1, do: target += 1}}
- {id: c, mode: repeat, tree: {check: target >= 1, do: terminate done}}
";
    let program = compile(&format!("{CONFIG}{modes}"), TERMINATION).unwrap();
    assert_eq!(
        program.rules().iter().map(|r| r.mode).collect::<Vec<_>>(),
        [RuleMode::Once, RuleMode::PerDraw, RuleMode::Repeat]
    );
    for (rule, path, message) in [
        ("- id: bad-id", "config.rules[0].id", "invalid rule id"),
        (
            "- {id: a, mode: once, tree: {check: target >= 1}}",
            "config.rules[0]",
            "at least one action",
        ),
        (
            "- {id: a, mode: always}",
            "config.rules[0].mode",
            "unsupported mode",
        ),
        (
            "- {id: a, mode: once, unknown: true}",
            "config.rules[0].unknown",
            "unsupported field",
        ),
        (
            "- {id: a, mode: once, tree: {check: target >= 1, do: target += 1}}\n- id: a",
            "config.rules[1].id",
            "duplicate rule id",
        ),
    ] {
        rejected(
            compile(&format!("{CONFIG}rules:\n{rule}"), TERMINATION),
            path,
            message,
        );
    }
}

#[test]
fn detects_pool_resolver_and_mixed_cycles_including_other_pool_entries() {
    let base = "schema_version: 3\nitems: [draw_count, target, gift, token]\n";
    for (body, cycle) in [
        ("pools: [{id: main, entries: [{weight: 1}, {weight: 1, do: draw main}]}]", "pool main -> pool main"),
        ("pools: [{id: a, entries: [{weight: 1, do: draw b}]}, {id: b, entries: [{weight: 1, do: draw a}]}]", "pool a -> pool b -> pool a"),
        ("pools: [{id: main, entries: [{weight: 1, do: gift += 1}]}]\nresolve: [{item: gift, keep: 0, steps: [gift -= 1, draw main]}]",
        "pool main -> resolve gift -> pool main"),
        ("pools: [{id: main, entries: [{weight: 1}]}]\nresolve: [{item: gift, keep: 0, steps: [gift -= 1, token = 1]}, {item: token, keep: 0, steps: [token -= 1, gift += 1]}]",
        "resolve gift -> resolve token -> resolve gift"),
    ] {
        rejected(compile(&format!("{base}{body}"), TERMINATION), "config", cycle);
    }
    let acyclic = format!(
        "{base}pools:
- id: main
  entries: [{{probability: 1, do: gift += 1}}]
- id: next
  entries: [{{probability: 1, do: [terminate stop, draw main]}}]
resolve:
- {{item: gift, keep: 0, steps: [gift -= 1, draw next]}}
"
    );
    compile(&acyclic, TERMINATION).unwrap();
}

#[test]
fn repeat_accounts_for_transitive_writes_and_ignores_unreachable_ones() {
    let config = "schema_version: 3
items: [draw_count, target, token]
pools:
- id: main
  entries: [{probability: 1, do: draw nested}]
- id: nested
  entries: [{weight: 1}, {weight: 1, do: token += 1}]
resolve:
- {item: token, keep: 0, steps: [token -= 1, target += 1]}
";
    for action in ["draw main", "draw nested", "token += 1", "token = 1"] {
        let rule = repeat(&format!(
            "{{check: target >= 1, do: [{action}, target -= 1]}}"
        ));
        rejected(
            compile(&format!("{config}{rule}"), TERMINATION),
            "config.rules[0].tree.do",
            "nested pool or item resolver may write checked item: target",
        );
    }
    let rule = repeat("{check: target >= 1, do: [draw main, target -= 1]}");
    let safe = config.replace(
        "token -= 1, target += 1",
        "token -= 1, terminate early, target += 1",
    );
    compile(&format!("{safe}{rule}"), TERMINATION).unwrap();
    let directly_terminates = repeat("{check: target >= 1, do: [draw main, terminate done]}");
    compile(&format!("{config}{directly_terminates}"), TERMINATION).unwrap();
}

#[test]
fn repeated_call_edges_preserve_repeat_reachability_and_runtime_actions() {
    let call_count = 50_000;
    let guard_count = 1000;
    let guards = (0..guard_count)
        .map(|i| format!("g{i}"))
        .collect::<Vec<_>>();
    let items = guards.join(", ");
    let writes = guards
        .iter()
        .map(|id| format!("{id} += 1"))
        .collect::<Vec<_>>()
        .join(", ");
    let calls = "draw nested, ".repeat(call_count);
    let mut config = format!(
        "schema_version: 3
items: [draw_count, target, {items}]
pools:
- id: main
  entries:
  - {{weight: 1, do: [{calls}draw safe]}}
  - {{weight: 1, do: draw nested}}
- id: nested
  entries: [{{weight: 1, do: draw leaf}}]
- id: leaf
  entries: [{{weight: 1, do: [{writes}, target += 1]}}]
- id: safe
  entries: [{{weight: 1, do: [terminate early, draw main]}}]
rules:
"
    );
    use std::fmt::Write;
    for guard in &guards {
        writeln!(config, "- {{id: {guard}, mode: repeat, tree: {{check: {guard} >= 1, do: [draw safe, {guard} -= 1]}}}}").unwrap();
    }
    assert!(config.len() < YAML_TEXT_LIMIT);
    let program = compile(&config, TERMINATION).unwrap();
    assert_eq!(program.rules().len(), guard_count);
    let actions = program.pool_entries()[0]
        .actions
        .get(program.actions())
        .unwrap();
    assert_eq!(actions.len(), call_count + 1);
    assert!(actions[..call_count]
        .iter()
        .all(|action| *action == Action::Draw { pool: 1 }));

    config.push_str(
        "- {id: bad, mode: repeat, tree: {check: target >= 1, do: [draw main, target -= 1]}}\n",
    );
    rejected(
        compile(&config, TERMINATION),
        &format!("config.rules[{guard_count}].tree.do"),
        "nested pool or item resolver may write checked item: target",
    );
}

#[test]
fn checks_long_acyclic_resolver_chains_iteratively() {
    let count = 10_000;
    let mut items = vec!["draw_count".to_string(), "target".into(), "guard".into()];
    items.extend((0..count).map(|i| format!("i{i}")));
    let mut config = format!("schema_version: 3\nitems: [{}]\npools: [{{id: main, entries: [{{probability: 1, do: i0 += 1}}]}}]\nresolve:\n", items.join(", "));
    use std::fmt::Write;
    for i in 0..count {
        let next = if i + 1 == count {
            "target".into()
        } else {
            format!("i{}", i + 1)
        };
        writeln!(
            config,
            "- item: i{i}\n  keep: 0\n  steps: [i{i} -= 1, {next} += 1]"
        )
        .unwrap();
    }
    config.push_str(&repeat("{check: guard >= 1, do: [draw main, guard -= 1]}"));
    assert!(config.len() < YAML_TEXT_LIMIT);
    assert_eq!(
        compile(&config, TERMINATION)
            .unwrap()
            .item_resolves()
            .iter()
            .flatten()
            .count(),
        count
    );
}

#[test]
fn normalizes_terminate_reasons_using_standard_whitespace() {
    let config = format!(
        "{CONFIG}initial: {}\n",
        json!([
            "terminate \u{85}first\u{85} \t second\u{85}",
            "terminate first second",
            "terminate \u{feff}first\u{feff}",
        ])
    );
    let program = compile(&config, TERMINATION).unwrap();
    assert_eq!(
        program.reasons(),
        ["done", "first second", "\u{feff}first\u{feff}"]
    );
    assert_eq!(
        program.initial().get(program.actions()).unwrap(),
        [
            Action::Terminate { reason: 1 },
            Action::Terminate { reason: 1 },
            Action::Terminate { reason: 2 }
        ],
    );
}

#[test]
fn sorts_normalized_reasons_and_remaps_all_terminate_actions() {
    let config = CONFIG.replace(
        "do: target += 1",
        "do: [terminate z, terminate 甲, terminate a]",
    );
    let escaped = json!(["terminate é", "terminate first\n  second", "terminate a"]);
    let config = format!("{config}initial: {escaped}\n");
    let termination = TERMINATION.replace("terminate done", "terminate z");
    let program = compile(&config, &termination).unwrap();
    assert_eq!(program.reasons(), ["a", "first second", "z", "é", "甲"]);
    let actual = program
        .actions()
        .iter()
        .filter_map(|action| match *action {
            Action::Terminate { reason } => Some(program.reasons()[reason as usize].as_str()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(actual, ["z", "甲", "a", "é", "first second", "a", "z"]);
}

#[test]
fn batch_validates_the_combined_reason_limit_after_deduplication() {
    use gachasimulate_types::MAX_REASONS;

    let reasons = (0..MAX_REASONS)
        .map(|reason| format!("terminate {reason:x}"))
        .collect::<Vec<_>>()
        .join(",");
    let config = format!("{CONFIG}initial: [{reasons}]\n");
    let reused = TERMINATION.replace("terminate done", "terminate 0");
    let error = validate_config_files(
        &config,
        &[
            term("reused.yaml", &reused),
            term("overflow.yaml", TERMINATION),
        ],
    )
    .unwrap_err();
    assert_eq!(error.failed_files, ["overflow.yaml"]);
    assert_eq!(error.diagnostics[0].path, "reasons");
    assert_eq!(
        compile(&config, &reused).unwrap().reasons().len(),
        MAX_REASONS
    );
    rejected(
        compile(&config, TERMINATION),
        "reasons",
        "invalid reason count",
    );
}

fn term(file: &str, content: &str) -> TerminationSource {
    TerminationSource {
        file: file.into(),
        content: content.into(),
    }
}

#[test]
fn batch_errors_follow_input_order_and_snapshot_selects_only_manifest_terminations() {
    let first = TERMINATION
        .replace("{}", "{target: 5}")
        .replace("done", "first");
    let bad_field = format!("{TERMINATION}unknown: true\n");
    let bad_check = TERMINATION
        .replace("target >= 1", "missing >= 1")
        .replace("done", "invalid");
    let cases = [
        term("first.yaml", &first),
        term("bad-field.yaml", &bad_field),
        term("bad-check.yaml", &bad_check),
        term("termination.yaml", TERMINATION),
    ];
    let error = validate_config_files(CONFIG, &cases).unwrap_err();
    assert_eq!(error.failed_files, ["bad-field.yaml", "bad-check.yaml"]);
    assert_eq!(error.diagnostics.len(), 2);
    assert_eq!(error.diagnostics[0].path, "termination.unknown");
    assert_eq!(error.diagnostics[1].path, "termination.finish.tree.check");
    validate_config_files(CONFIG, &[]).unwrap();
    let invalid = CONFIG.replace("every_draw: draw_count += 1", "every_draw: missing += 1");
    let error = validate_config_files(&invalid, &cases).unwrap_err();
    assert_eq!(error.failed_files, ["config.yaml"]);
    assert_eq!(error.diagnostics[0].path, "config.every_draw[0]");

    let mut snapshot = ConfigSnapshot {
        manifest_yaml: MANIFEST.into(),
        config_yaml: CONFIG.into(),
        terminations: cases.into(),
    };
    rejected(
        compile_snapshot(&snapshot, "first.yaml", "target"),
        "termination_file",
        "not listed",
    );
    let selected = compile_snapshot(&snapshot, "termination.yaml", "target").unwrap();
    assert_eq!(
        selected.items()[selected.result_item() as usize].id,
        "target"
    );
    assert_eq!(selected.reasons(), ["done"]);
    snapshot.terminations.last_mut().unwrap().content =
        "finish:\n  when: missing >= 1\n  stop: done".into();
    let diagnostic = rejected(
        compile_snapshot(&snapshot, "termination.yaml", "target"),
        "termination.finish.when",
        "unknown item id: missing",
    );
    assert!(diagnostic.message.contains("termination.yaml"));
    assert!(diagnostic.message.contains("line 2 column 9"));
    snapshot.terminations.pop();
    rejected(
        compile_snapshot(&snapshot, "termination.yaml", "target"),
        "termination_file",
        "missing from config snapshot",
    );
    snapshot.manifest_yaml = "id: test\n".into();
    rejected(
        compile_snapshot(&snapshot, "termination.yaml", "target"),
        "manifest.name",
        "non-empty",
    );
}

#[test]
fn rejects_float_integers_unquoted_bool_keys_and_omap_lists() {
    let valid_config = "\
schema_version: 3
items:
  - draw_count: 抽数
  - 'true': Lucky
pools:
  - id: 'false'
    entries:
      - probability: 1
        do: true += 1
resolve:
  - item: 'true'
    keep: 1
    steps: true -= 1
every_draw: draw_count += 1
";
    let valid_termination = "\
keep:
  'true': 2
finish:
  tree:
    check: true >= 1
    do: terminate done
";
    let program = compile(valid_config, valid_termination).unwrap();
    assert_eq!(program.items()[1].id, "true");
    assert_eq!(program.items()[1].name, "Lucky");
    assert_eq!(program.pools()[0].id, "false");
    assert_eq!(program.item_resolves()[1].unwrap().retain, 2);

    // Integral floats are rejected where integers are required.
    rejected(
        compile(
            &valid_config.replace("schema_version: 3", "schema_version: 3.0"),
            valid_termination,
        ),
        "config.schema_version",
        "must be 3",
    );
    rejected(
        compile(
            &valid_config.replace("keep: 1", "keep: 1.0"),
            valid_termination,
        ),
        "config.resolve[0].keep",
        "safe integer",
    );
    rejected(
        compile(
            valid_config,
            &valid_termination.replace("'true': 2", "'true': 2e0"),
        ),
        "termination.keep.true",
        "safe integer",
    );

    // Unquoted YAML booleans are not accepted as mapping keys.
    rejected(
        compile(
            &valid_config.replace("- 'true': Lucky", "- true: Lucky"),
            valid_termination,
        ),
        "config.items[1]",
        "mapping keys must be strings",
    );
    rejected(
        compile(
            &valid_config.replace("id: 'false'", "id: false"),
            valid_termination,
        ),
        "config.pools[0].id",
        "expected pool id",
    );

    // !!omap is rejected where schema requires a list.
    let omap_items = valid_config.replace(
        "items:\n  - draw_count: 抽数\n  - 'true': Lucky",
        "items: !!omap [{draw_count: 抽数}]",
    );
    rejected(
        compile(&omap_items, valid_termination),
        "config.items",
        "must be a list",
    );
}

#[test]
fn alternating_repeat_guards_reuse_reachability_without_scanning_unrelated_chains() {
    let mut config = String::from(
        "schema_version: 3\nitems: [a, b]\npools:\n- id: unrelated\n  entries:\n  - probability: 1\n",
    );
    for i in 0..500 {
        config.push_str(&format!(
            "- id: chain_{i}\n  entries:\n  - probability: 1\n"
        ));
        if i + 1 < 500 {
            config.push_str(&format!("    do: draw chain_{}\n", i + 1));
        } else {
            config.push_str("    do: [a += 1, b += 1]\n");
        }
    }
    config.push_str("rules:\n");
    for i in 0..200 {
        let item = if i % 2 == 0 { "a" } else { "b" };
        config.push_str(&format!(
            "- {{id: r_{i}, mode: repeat, tree: {{check: {item} >= 1, do: [draw unrelated, {item} -= 1]}}}}\n"
        ));
    }
    let termination = "finish:\n  tree:\n    check: a >= 1\n    do: terminate done\n";
    let program = compile_yaml(&config, termination, MANIFEST, "a").unwrap();
    assert_eq!(program.rules().len(), 200);
}

const STAGES: &str = "schema_version: 3
items: [draw_count]
every_draw: draw_count += 1
stages:
  - {pool: a, item: {shard: 碎片}, chance: 0.25, rule: advance}
  - {pool: b, item: target, chance: 1}
";

#[test]
fn stages_append_selectable_items_and_switch_during_the_rule_phase() {
    let items = read_config_items(STAGES).unwrap();
    assert_eq!(
        items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
        ["draw_count", "shard", "target"]
    );
    assert_eq!(items[1].name, "碎片");
    assert_eq!(
        items,
        read_config_items(&STAGES.replace("chance: 1", "chance: invalid")).unwrap()
    );
    assert_eq!(
        items,
        validate_config_files(STAGES, &[term("done.yaml", TERMINATION)]).unwrap()
    );
    let p = compile_yaml(STAGES, TERMINATION, MANIFEST, "target").unwrap();
    assert_eq!(p.result_item(), 2);
    assert_eq!(p.pools()[0].entries.count, 2);
    assert_eq!(p.pools()[1].entries.count, 1);
    assert_eq!(
        p.pool_entries()
            .iter()
            .map(|e| e.threshold)
            .collect::<Vec<_>>(),
        [0.25, 1.0, 1.0]
    );
    assert_eq!(p.pool_entries()[1].actions.count, 0);
    for (entry, item) in [(0, 1), (2, 2)] {
        assert_eq!(
            p.pool_entries()[entry].actions.get(p.actions()).unwrap(),
            [Action::AddItem { item, amount: 1 }]
        );
    }
    assert_eq!(p.rules().len(), 1);
    let rule = &p.rules()[0];
    assert_eq!((&*rule.id, rule.mode), ("advance", RuleMode::Once));
    let ConditionNode::Check {
        item,
        op,
        value,
        actions,
    } = p.condition_nodes()[rule.condition as usize]
    else {
        panic!()
    };
    assert_eq!(
        (item, op, value),
        (1, gachasimulate_config::Comparison::Ge, 1)
    );
    assert_eq!(
        actions.get(p.actions()).unwrap(),
        [Action::Change { pool: 1 }]
    );
    for (from, to, path) in [
        ("pool: b", "pool: a", "config.stages[1].pool"),
        ("item: target", "item: shard", "config.stages[1].item"),
        ("item: target", "item: draw_count", "config.stages[1].item"),
        (", rule: advance", "", "config.stages[0].rule"),
        (
            "chance: 1",
            "chance: 1, rule: extra",
            "config.stages[1].rule",
        ),
        ("stages:", "rules: []\nstages:", "config.stages"),
        ("stages:", "pools: []\nstages:", "config.stages"),
    ] {
        rejected(compile(&STAGES.replace(from, to), TERMINATION), path, "");
    }
    for chance in ["0", "1.1", "-0.1", "true", ".inf", "'1'"] {
        let config = STAGES.replace("0.25", chance);
        let batch = validate_config_files(&config, &[]).unwrap_err();
        assert_eq!(batch.failed_files, ["config.yaml"]);
        assert_eq!(batch.diagnostics[0].path, "config.stages[0].chance");
        assert!(
            batch.diagnostics[0].message.contains("line 5 column 42"),
            "{batch:?}"
        );
    }
    rejected(
        read_config_items("stages: []"),
        "config.stages",
        "non-empty",
    );
    rejected(
        read_config_items(&STAGES.replace("version: 3", "version: 2")),
        "config.schema_version",
        "must be 3",
    );
}

#[test]
fn milestones_and_batch_match_explicit_rules_and_steps() {
    let cfg = format!(
        "{CONFIG}resolve:
  - {{item: target, keep: 1, batch: 2, do: token += 3}}
rules:
  - {{id: before, mode: per_draw, when: token >= 1, do: token = 0}}
  - milestones: draw_count
    awards:
      - {{at: 1, do: [target += 2, token += 1]}}
      - {{at: 4, id: bonus, do: target += 4}}
  - {{id: after, mode: once, when: token >= 5, do: terminate done}}
"
    );
    let expanded = cfg
        .replace(
            "batch: 2, do: token += 3",
            "steps: [target -= 2, token += 3]",
        )
        .replace(
            "  - milestones: draw_count\n    awards:\n      - {at: 1,",
            "  - {id: draw_count_1, mode: once, when: draw_count >= 1,",
        )
        .replace(
            "      - {at: 4, id: bonus,",
            "  - {id: bonus, mode: once, when: draw_count >= 4,",
        );
    assert_eq!(
        compile(&cfg, TERMINATION).unwrap(),
        compile(&expanded, TERMINATION).unwrap()
    );
    for (from, to, path) in [
        ("at: 4", "at: 0", "config.rules[1].awards[1].at"),
        ("at: 4", "at: 1", "config.rules[1].awards[1].at"),
        ("at: 4", "at: 4.0", "config.rules[1].awards[1].at"),
        ("target += 4", "[]", "config.rules[1].awards[1].do"),
        (
            "id: before",
            "id: draw_count_1",
            "config.rules[1].awards[0].id",
        ),
        ("id: bonus", "id: after", "config.rules[2].id"),
        ("batch: 2", "batch: 0", "config.resolve[0].batch"),
        ("batch: 2", "steps: target -= 2", "config.resolve[0].do"),
        ("token += 3", "target -= 2", "config.resolve[0].do"),
        ("token += 3", "token -= 1", "config.resolve[0].do"),
        ("mode: once, ", "", "config.rules[2].mode"),
        (
            "do: target += 1",
            "actions: target += 1",
            "config.pools[0].entries[0].actions",
        ),
    ] {
        rejected(compile(&cfg.replace(from, to), TERMINATION), path, "");
    }
    let huge = "x".repeat(300_000);
    let cfg = cfg
        .replace("items: [", &format!("items: [{huge}, "))
        .replace("milestones: draw_count", &format!("milestones: {huge}"))
        .replace("id: bonus, ", "")
        .replace(
            "  - {id: after",
            "      - {at: 5, do: target += 1}\n      - {at: 6, do: target += 1}\n  - {id: after",
        );
    assert!(cfg.len() < YAML_TEXT_LIMIT);
    rejected(
        compile(&cfg, TERMINATION),
        "config.rules[1].awards[3]",
        "exceed",
    );
}

#[test]
fn first_matches_one_or_tree_with_ordered_branch_actions_and_normalized_stops() {
    let config = format!(
        "{CONFIG}rules:
  - id: pick
    mode: once
    first:
      - {{when: {{all: [target >= 1, {{any: [token == 0, draw_count >= 1]}}]}}, do: token += 1}}
      - {{when: draw_count >= 1, do: token += 2}}
"
    );
    let expanded = format!(
        "{CONFIG}rules:
  - id: pick
    mode: once
    tree:
      any:
        - all:
            - check: target >= 1
            - any: [{{check: token == 0}}, {{check: draw_count >= 1}}]
          do: token += 1
        - {{check: draw_count >= 1, do: token += 2}}
"
    );
    let finish = "finish:
  first:
    - {when: target >= 1, do: token += 1, stop: ' z　 end '}
    - {when: token >= 1, do: terminate z end, stop: a}";
    let tree = "finish:
  tree:
    any:
      - {check: target >= 1, do: [token += 1, terminate z end]}
      - {check: token >= 1, do: [terminate z end, terminate a]}";
    let p = compile(&config, finish).unwrap();
    assert_eq!(p.reasons(), ["a", "z end"]);
    assert_eq!(p, compile(&expanded, tree).unwrap());
    for (body, path) in [
        ("first: []", "first"),
        ("when: target > 1", "stop"),
        ("when: target > 1, stop: '  '", "stop"),
        ("when: target > 1, stop: false", "stop"),
        ("when: {all: [], do: token += 1}, stop: end", "when.do"),
        ("when: {any: []}, stop: end", "when.any"),
        ("when: target > 1, stop: end, tree: {}", "when"),
    ] {
        rejected(
            compile(CONFIG, &format!("finish: {{{body}}}")),
            &format!("termination.finish.{path}"),
            "",
        );
    }
    let nested = |n| {
        format!(
            "finish: {{first: [{{when: {}target >= 1{}, stop: end}}]}}",
            "{all: [".repeat(n),
            "]}".repeat(n)
        )
    };
    compile(CONFIG, &nested(MAX_CONDITION_DEPTH - 2)).unwrap();
    assert!(compile(CONFIG, &nested(MAX_CONDITION_DEPTH - 1))
        .unwrap_err()
        .to_string()
        .contains("depth exceeds"));
}
