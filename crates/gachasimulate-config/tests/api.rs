use std::fs;
use std::path::{Path, PathBuf};

use gachasimulate_config::{
    compile_snapshot, compile_yaml, read_config_items, read_config_manifest, read_repository_index,
    read_repository_manifest, validate_config_files, validate_config_package, ConfigPackageBytes,
    ConfigSnapshot, RuleMode, TerminationSource,
};
use gachasimulate_types::fixtures::{config_package, deterministic_program, EXAMPLE_INDEX_JSON};

#[test]
fn compiler_entry_points_accept_the_shared_fixture() {
    let snapshot = config_package().snapshot;
    let termination = &snapshot.terminations[0];
    let program = compile_snapshot(&snapshot, &termination.file, "score").unwrap();
    let direct = compile_yaml(
        &snapshot.config_yaml,
        &termination.content,
        &snapshot.manifest_yaml,
        "score",
    )
    .unwrap();
    assert_eq!(program, direct);
    let expected = deterministic_program();
    assert_eq!(program.items(), expected.items());
    assert_eq!(program.reasons(), expected.reasons());
    assert_eq!(
        program.initial().get(program.actions()),
        expected.initial().get(expected.actions())
    );
    assert_eq!(
        program.every_draw().get(program.actions()),
        expected.every_draw().get(expected.actions())
    );
    assert_eq!(
        validate_config_files(&snapshot.config_yaml, &snapshot.terminations).unwrap(),
        program.items()
    );
    assert_eq!(
        read_config_items(&snapshot.config_yaml).unwrap(),
        program.items()
    );
    let manifest = read_config_manifest(&snapshot.manifest_yaml).unwrap();
    assert_eq!(manifest.terminations[0].file, termination.file);
}

#[test]
fn repository_entry_points_accept_the_shared_fixture() {
    let package = config_package();
    assert_eq!(
        read_repository_index(EXAMPLE_INDEX_JSON).unwrap(),
        package.index
    );
    let manifest = read_repository_manifest(&package.snapshot.manifest_yaml).unwrap();
    assert_eq!(
        validate_config_package(&package.index.configs[0].id, &package.file_bytes).unwrap(),
        manifest,
    );
}

fn sorted_children(path: &Path) -> Vec<PathBuf> {
    let mut paths = fs::read_dir(path)
        .unwrap_or_else(|err| panic!("{}: {err}", path.display()))
        .map(|entry| entry.unwrap().path())
        .collect::<Vec<_>>();
    paths.sort();
    paths
}

fn text(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|err| panic!("{}: {err}", path.display()))
}

fn check_sources(root: &Path, require_package: bool) -> (usize, usize) {
    if !root.join("config.yaml").is_file() {
        return sorted_children(root)
            .iter()
            .filter(|path| path.is_dir())
            .map(|path| check_sources(path, require_package))
            .fold((0, 0), |(cases, terms), (c, t)| (cases + c, terms + t));
    }
    let config_yaml = text(&root.join("config.yaml"));
    let manifest_yaml = text(&root.join("manifest.yaml"));
    let manifest = read_config_manifest(&manifest_yaml)
        .unwrap_or_else(|err| panic!("{}: {err}", root.display()));
    let terminations = manifest
        .terminations
        .iter()
        .map(|term| TerminationSource {
            file: term.file.clone(),
            content: text(&root.join(&term.file)),
        })
        .collect::<Vec<_>>();
    let snapshot = ConfigSnapshot {
        manifest_yaml,
        config_yaml,
        terminations,
    };
    let items = validate_config_files(&snapshot.config_yaml, &snapshot.terminations)
        .unwrap_or_else(|err| panic!("{}: {err}: {:?}", root.display(), err.diagnostics));
    assert!(
        !items.is_empty(),
        "{}: expected at least one item",
        root.display()
    );
    let result = items
        .iter()
        .find(|item| item.id == "draw_count")
        .unwrap_or(&items[0]);
    for term in &snapshot.terminations {
        let program = compile_snapshot(&snapshot, &term.file, &result.id)
            .unwrap_or_else(|err| panic!("{}: {err}", root.join(&term.file).display()));
        assert_eq!(program.items(), items);
        assert_eq!(&program.items()[program.result_item() as usize], result);
    }
    if require_package {
        let files = sorted_children(root)
            .iter()
            .map(|path| ConfigPackageBytes {
                path: path.file_name().unwrap().to_str().unwrap().into(),
                bytes: fs::read(path).unwrap(),
            })
            .collect::<Vec<_>>();
        let id = root.file_name().unwrap().to_str().unwrap();
        assert_eq!(
            validate_config_package(id, &files)
                .unwrap_or_else(|err| panic!("{}: {err}", root.display())),
            manifest,
        );
    }
    (1, snapshot.terminations.len())
}

const MINIMAL_MANIFEST: &str =
    "id: sample\nname: Sample\ndescription: ''\nterminations: [{file: termination.yaml, name: Done}]\n";

#[test]
fn compiles_multi_path_termination_case() {
    let config_yaml = "\
schema_version: 2
items:
  - draw_count: 抽数
  - target
  - token
pools:
  - main:
      - probability: 0.1
        actions: target += 1
      - probability: 0.9
        actions: token += 1
initial:
  - change main
every_draw:
  - draw_count += 1
";
    let termination_yaml = "\
retained_items:
  - target: 1
  - token: 5
termination_rule:
  condition:
    op: OR
    children:
      - check: target >= 1
        actions: terminate target_acquired
      - check: token >= 5
        actions: terminate exchange_fallback
";
    let snapshot = ConfigSnapshot {
        manifest_yaml: MINIMAL_MANIFEST.into(),
        config_yaml: config_yaml.into(),
        terminations: vec![TerminationSource {
            file: "termination.yaml".into(),
            content: termination_yaml.into(),
        }],
    };
    let validated = validate_config_files(&snapshot.config_yaml, &snapshot.terminations).unwrap();
    let program = compile_snapshot(&snapshot, "termination.yaml", "draw_count").unwrap();
    assert_eq!(validated, program.items());
    assert_eq!(
        program.items()[program.result_item() as usize].id,
        "draw_count"
    );
    assert_eq!(program.items()[0].name, "抽数");
    assert_eq!(
        program
            .items()
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>(),
        ["draw_count", "target", "token"]
    );
    assert_eq!(program.pools().len(), 1);
    assert_eq!(program.pools()[0].id, "main");
    assert_eq!(program.reasons(), ["exchange_fallback", "target_acquired"]);
}

#[test]
fn compiles_migrated_yaml_semantics_cases() {
    // Nested AND/OR condition tree in a `per_draw` rule paired with a `repeat` rule.
    let condition_tree_program = compile_yaml(
        "\
schema_version: 2
items:
  - draw_count: 抽数
  - token
  - bonus
  - target
pools:
  - main:
      - probability: 1.0
        actions: token += 2
rules:
  - grant_bonus:
      mode: per_draw
      condition:
        op: AND
        children:
          - check: token >= 1
          - op: OR
            children:
              - check: draw_count >= 1
              - check: target >= 1
        actions:
          - token -= 1
          - bonus += 1
  - convert_bonus:
      mode: repeat
      condition:
        check: bonus >= 3
        actions:
          - bonus -= 3
          - target += 1
initial:
  - change main
every_draw:
  - draw_count += 1
",
        "\
retained_items:
  - target: 2
termination_rule:
  condition:
    op: OR
    children:
      - check: target >= 2
        actions: terminate target_quota
      - check: draw_count >= 10
        actions: terminate draw_cap
",
        MINIMAL_MANIFEST,
        "draw_count",
    )
    .unwrap();
    assert_eq!(
        condition_tree_program
            .rules()
            .iter()
            .map(|rule| (rule.id.as_str(), rule.mode))
            .collect::<Vec<_>>(),
        [
            ("grant_bonus", RuleMode::PerDraw),
            ("convert_bonus", RuleMode::Repeat),
        ]
    );
    assert_eq!(
        condition_tree_program.reasons(),
        ["draw_cap", "target_quota"]
    );

    // Mixed probability & weight pools with `item_resolve` doing a nested draw.
    let nested_draw_program = compile_yaml(
        "\
schema_version: 2
items:
  - draw_count: 抽数
  - gift
  - target
  - shard
pools:
  - main:
      - probability: 1.0
        actions: gift += 1
  - gift_pool:
      - weight: 1
        actions: target += 1
      - weight: 4
        actions: shard += 1
item_resolve:
  - item: gift
    retain: 0
    actions:
      - gift -= 1
      - draw gift_pool
initial:
  - change main
every_draw:
  - draw_count += 1
",
        "\
retained_items:
  - target: 1
termination_rule:
  condition:
    op: OR
    children:
      - check: target >= 1
        actions: terminate target_acquired
      - check: draw_count >= 20
        actions: terminate draw_cap
",
        MINIMAL_MANIFEST,
        "draw_count",
    )
    .unwrap();
    assert_eq!(nested_draw_program.pools().len(), 2);
    assert_eq!(nested_draw_program.item_resolves()[1].unwrap().retain, 0);
    assert_eq!(nested_draw_program.pool_entries()[1].threshold, 0.2);

    // Non-zero `retain` in `item_resolve` combined with a `repeat` rule drawing an auxiliary pool.
    let duplicate_resolve_program = compile_yaml(
        "\
schema_version: 2
items:
  - draw_count: 抽数
  - shard: 碎片
  - token: 兑换代币
  - reward: 奖励
pools:
  - main:
      - probability: 0.25
        actions: shard += 1
      - probability: 0.75
        actions: token += 1
  - exchange:
      - probability: 1
        actions: reward += 1
item_resolve:
  - item: shard
    retain: 1
    actions:
      - shard -= 1
      - token += 1
initial:
  - change main
rules:
  - redeem:
      mode: repeat
      condition:
        check: token >= 4
        actions:
          - token -= 4
          - draw exchange
every_draw:
  - draw_count += 1
",
        "\
retained_items:
  - reward: 1
termination_rule:
  condition:
    op: OR
    children:
      - check: reward >= 2
        actions: terminate collection_goal
      - check: draw_count >= 100
        actions: terminate draw_cap
",
        MINIMAL_MANIFEST,
        "draw_count",
    )
    .unwrap();
    let shard_resolve = duplicate_resolve_program.item_resolves()[1].unwrap();
    assert_eq!(shard_resolve.retain, 1);
    assert_eq!(shard_resolve.reduce_per_batch, 1);
    assert_eq!(duplicate_resolve_program.rules()[0].mode, RuleMode::Repeat);

    // Multi-entry weighted pool, multi-action `every_draw`, and `once` staged pool switching.
    let staged_weighted_program = compile_yaml(
        "\
schema_version: 2
items:
  - draw_count: 抽数
  - cost_count: 消耗
  - phase_token
  - target
  - shard
  - dust
  - common_a
  - common_b
  - common_c
  - common_d
pools:
  - early:
      - weight: 1
        actions: target += 1
      - weight: 4
        actions: shard += 5
      - weight: 10
        actions: dust += 3
      - weight: 20
        actions: common_a += 1
      - weight: 20
        actions: common_b += 1
      - weight: 20
        actions: common_c += 1
      - weight: 25
        actions: common_d += 1
  - late:
      - weight: 1
        actions: target += 1
      - weight: 1
        actions: phase_token += 1
rules:
  - switch_stage:
      mode: once
      condition:
        check: draw_count >= 5
        actions: change late
initial:
  - change early
every_draw:
  - draw_count += 1
  - cost_count += 1
",
        "\
retained_items:
  - target: 1
termination_rule:
  condition:
    op: OR
    children:
      - check: target >= 1
        actions: terminate target_acquired
      - check: draw_count >= 40
        actions: terminate draw_cap
",
        MINIMAL_MANIFEST,
        "draw_count",
    )
    .unwrap();
    assert_eq!(staged_weighted_program.pools().len(), 2);
    assert_eq!(staged_weighted_program.pools()[0].entries.count, 7);
    assert_eq!(staged_weighted_program.rules()[0].mode, RuleMode::Once);
    assert_eq!(staged_weighted_program.every_draw().count, 2);

    // Full multi-stage package with chained `item_resolve`, non-first reduce action,
    // manifest metadata containing nulls, and nested OR(AND(...), check) multi-word reasons.
    let full_manifest = "\
id: test
name: test
description: test
terminations:
- file: termination.yaml
  name: termination
metadata:
  name: test
  source: null
  game: null
  time: '2026_4_13'
  cost_id: test_coin
  cost_name: 测试币
  amount: 10
  per_cost_to_rmb: 1
";
    let full_config = "\
items:
- draw_count: 抽数
- target_item_1: 目标物品_1
- target_item_2: 目标物品_2
- target_item_3: 目标物品_3
- random_precious_item: 随机珍贵物品
- random_ordinary_item: 随机普通物品
- precious_item_1: 珍贵物品_1
- precious_item_2: 珍贵物品_2
- precious_item_3: 珍贵物品_3
- ordinary_item_1: 普通物品_1
- ordinary_item_2: 普通物品_2
- ordinary_item_3: 普通物品_3
- general_fragment: 通用碎片
- cost_count: Cost
pools:
- begin_pool:
  - probability: 0.01
    actions: target_item_1 += 1
  - probability: 0.09
    actions: random_precious_item += 1
  - probability: 0.6
    actions: random_ordinary_item += 1
  - probability: 0.3
    actions: general_fragment += 5
- pool_1:
  - probability: 0.005
    actions: target_item_2 += 1
  - probability: 0.095
    actions: random_precious_item += 1
  - probability: 0.7
    actions: random_ordinary_item += 1
  - probability: 0.2
    actions: general_fragment += 5
- pool_2:
  - probability: 0.001
    actions: target_item_3 += 1
  - probability: 0.099
    actions: random_precious_item += 1
  - probability: 0.8
    actions: random_ordinary_item += 1
  - probability: 0.1
    actions: general_fragment += 5
- precious_item_pool:
  - probability: 0.1
    actions: precious_item_1 += 1
  - probability: 0.3
    actions: precious_item_2 += 1
  - probability: 0.6
    actions: precious_item_3 += 1
- ordinary_item_pool:
  - probability: 0.1
    actions: ordinary_item_1 += 1
  - probability: 0.3
    actions: ordinary_item_2 += 1
  - probability: 0.6
    actions: ordinary_item_3 += 1
every_draw:
- draw_count += 1
- cost_count += 10
- general_fragment += 1
rules:
- have_target_item_1:
    mode: once
    condition:
      check: target_item_1 >= 1
      actions:
      - change pool_1
- have_target_item_2:
    mode: once
    condition:
      check: target_item_2 >= 1
      actions:
      - change pool_2
item_resolve:
- item: random_precious_item
  retain: 0
  actions:
  - random_precious_item -= 1
  - draw precious_item_pool
- item: random_ordinary_item
  retain: 0
  actions:
  - random_ordinary_item -= 1
  - draw ordinary_item_pool
- item: precious_item_1
  retain: 0
  actions:
  - general_fragment += 120
  - precious_item_1 -= 1
- item: precious_item_2
  retain: 0
  actions:
  - general_fragment += 60
  - precious_item_2 -= 1
- item: precious_item_3
  retain: 0
  actions:
  - general_fragment += 20
  - precious_item_3 -= 1
- item: ordinary_item_1
  retain: 0
  actions:
  - general_fragment += 60
  - ordinary_item_1 -= 1
- item: ordinary_item_2
  retain: 0
  actions:
  - general_fragment += 30
  - ordinary_item_2 -= 1
- item: ordinary_item_3
  retain: 0
  actions:
  - general_fragment += 10
  - ordinary_item_3 -= 1
initial:
- change begin_pool
schema_version: 2
";
    let full_termination = "\
retained_items:
- target_item_1: 1
- target_item_2: 1
- target_item_3: 1
- general_fragment: 10000
termination_rule:
  condition:
    op: OR
    children:
    - op: AND
      children:
      - check: target_item_1 >= 1
      - check: target_item_2 >= 1
      - check: target_item_3 >= 1
      actions: terminate all target items obtained
    - check: general_fragment >= 10000
      actions: terminate fragment exchange
";
    let package_files = [
        ConfigPackageBytes {
            path: "manifest.yaml".into(),
            bytes: full_manifest.as_bytes().to_vec(),
        },
        ConfigPackageBytes {
            path: "config.yaml".into(),
            bytes: full_config.as_bytes().to_vec(),
        },
        ConfigPackageBytes {
            path: "termination.yaml".into(),
            bytes: full_termination.as_bytes().to_vec(),
        },
    ];
    let manifest = validate_config_package("test", &package_files).unwrap();
    assert_eq!(manifest.id, "test");
    let full_program =
        compile_yaml(full_config, full_termination, full_manifest, "cost_count").unwrap();
    assert_eq!(full_program.items().len(), 14);
    assert_eq!(
        full_program.items()[full_program.result_item() as usize].id,
        "cost_count"
    );
    assert_eq!(full_program.pools().len(), 5);
    assert_eq!(full_program.rules().len(), 2);
    assert_eq!(
        full_program
            .item_resolves()
            .iter()
            .filter(|entry| entry.is_some())
            .count(),
        8
    );
    assert_eq!(
        full_program.reasons(),
        ["all target items obtained", "fragment exchange"]
    );
}

#[test]
#[ignore = "requires GACHASIMULATE_OFFICIAL_CONFIGS to point at the official configs directory"]
fn compiles_all_official_configs() {
    let path = std::env::var_os("GACHASIMULATE_OFFICIAL_CONFIGS")
        .expect("set GACHASIMULATE_OFFICIAL_CONFIGS");
    let (cases, terms) = check_sources(Path::new(&path), true);
    assert!(cases > 0 && terms >= cases);
    eprintln!("Validated {cases} official packages and {terms} terminations");
}
