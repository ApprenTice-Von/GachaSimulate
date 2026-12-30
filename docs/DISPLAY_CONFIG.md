# DisplayConfig

DisplayConfig v3 是 GSR 对应的独立展示配置，以 `<stem>.visualize.json` sidecar 保存。它与 [Analysis](ANALYSIS.md) 共同构成桌面端多图表结果展示与 4K 素材导出的唯一输入契约。一份 GSR 与单份 sidecar 即可驱动全部四张图表画面，不额外拆分多个配置文件。

## 结构与字段职责

对象必须满足 [`display_config.schema.json`](schemas/display_config.schema.json)。顶层与 `charts` 及其各子对象均要求精确匹配必填字段，不允许任何未知字段：

```json
{
  "display_version": 3,
  "theme": "dark",
  "title": "标题待填写",
  "subtitle": "副标题待填写",
  "target": "目标待填写",
  "result_item_name": "抽数",
  "result_item_unit": "",
  "charts": {
    "summary": {
      "note": "MEAN 受极端值影响，P50 表示一半结果不超过该值，P95 表示 95% 结果不超过该值。MIN、MAX 受模拟次数影响，不代表理论极限。"
    },
    "cdf": {
      "note": "",
      "x_range": "all",
      "markers": "all"
    },
    "pmf": {
      "note": "",
      "bin_width": null,
      "x_range": "all",
      "show_reference_lines": true
    },
    "hazard": {
      "note": "条件达成率表示此前未达成时在当次或当前区间达成的概率；低幸存样本尾部波动较大。",
      "bin_width": null,
      "show_confidence_band": true,
      "show_low_sample_tail": false
    }
  }
}
```

### 顶层共享字段

| 字段 | 约束与用途 |
| --- | --- |
| `display_version` | 固定为整数 `3` |
| `theme` | 枚举 `"dark" \| "light"`，控制全部四张画布及 4K 导出的浅色/深色主题 |
| `title` | 字符串，画面主标题；允许为空字符串 |
| `subtitle` | 字符串，主标题下的副标题；空字符串表示不展示副标题 |
| `target` | 字符串，模拟目标说明；不修改模拟目标或规则，允许为空字符串 |
| `result_item_name` | 非空字符串，控制结果物品的展示名称，不修改 item ID |
| `result_item_unit` | 字符串，累计结果与统计指标展示值的单位；空字符串表示不追加单位 |
| `charts` | 对象，包含 `summary`、`cdf`、`pmf`、`hazard` 四个必填图表配置子对象 |

### 各图专属配置（`charts`）

| 路径 | 类型与取值约束 | 默认值（缺失 sidecar 时） | 用途 |
| --- | --- | --- | --- |
| `charts.summary.note` | 字符串（允许空串） | 见上方示例 | 核心指标总览底部说明 |
| `charts.cdf.note` | 字符串（允许空串） | `""` | 累计分布图底部说明；空串时不占位 |
| `charts.cdf.x_range` | `"all" \| "p995" \| "p99"` | `"all"` | 累计分布图横轴可视范围截断口径 |
| `charts.cdf.markers` | `"all" \| "key" \| "none"` | `"all"` | 累计分布图标记显示层级（全部 / 仅核心 / 无标记） |
| `charts.pmf.note` | 字符串（允许空串） | `""` | 概率分布图底部说明；空串时不占位 |
| `charts.pmf.bin_width` | `null` 或安全正整数 `1..=9007199254740991` | `null` | `null` 自动选择离散精确或等宽分箱；正整数按固定箱宽聚合 |
| `charts.pmf.x_range` | `"all" \| "p995" \| "p99"` | `"all"` | 概率分布图横轴可视范围截断口径（不改变柱高分母） |
| `charts.pmf.show_reference_lines` | 布尔值 | `true` | 是否在概率分布图叠加 `P50 / MEAN / P95` 垂线参考 |
| `charts.hazard.note` | 字符串（允许空串） | 见上方示例 | 条件达成率图底部说明 |
| `charts.hazard.bin_width` | `null` 或安全正整数 `1..=9007199254740991` | `null` | `null` 自动选择单步或等宽分箱；正整数按固定箱宽聚合 |
| `charts.hazard.show_confidence_band` | 布尔值 | `true` | 是否绘制 Wilson 95% 置信区间带 |
| `charts.hazard.show_low_sample_tail` | 布尔值 | `false` | `false` 在可靠幸存样本上限截断；`true` 以虚线续绘低样本尾部 |

当前正在查看的图表类型（`summary` / `cdf` / `pmf` / `hazard`）属于前端会话内状态，不写入 DisplayConfig；每次载入结果时默认进入 `summary`。

### 各图字段消费与调整入口

| 字段 | 核心指标总览 (`summary`) | 累计分布 (`cdf`) | 概率分布 (`pmf`) | 条件达成率 (`hazard`) | 调整入口 |
| --- | --- | --- | --- | --- | --- |
| `theme` | 全局浅/深画布主题 | 全局浅/深画布主题 | 全局浅/深画布主题 | 全局浅/深画布主题 | 结果可视化顶栏画布主题切换 |
| `title` / `subtitle` | 页头左侧 | 页头左侧 | 页头左侧 | 页头左侧 | 完整画面原位编辑 |
| `target` | 页头右侧 | 页头右侧 | 页头右侧 | 页头右侧 | 完整画面原位编辑 |
| `result_item_name` | 页头累计行 | 页头累计行 + 横轴 | 页头累计行 + 横轴 | 页头指标行 + 横轴 | 完整画面原位编辑 |
| `result_item_unit` | 指标与累计行 | 右栏与累计行 | 右栏与累计行 | 不展示（主读数为 `%`） | 完整画面原位编辑 |
| `charts.<id>.note` | 底部说明（空时不占位） | 底部说明（空时不占位） | 底部说明（空时不占位） | 底部说明（空时不占位） | 完整画面原位编辑 |
| `x_range` / `markers` / `bin_width` / 开关项 | — | `x_range`、`markers` | `bin_width`、`x_range`、`show_reference_lines` | `bin_width`、`show_confidence_band`、`show_low_sample_tail` | 图表预览检查器 |

各图表坐标轴标题与刻度均保持无单位，各图具体数据口径与视觉表达见 [Visualization Design](VISUALIZATION_DESIGN.md#数据表达与文案)。

## 数据来源与保存

`result_item.id`、`totals.result`、`totals.runs`、分布观测点、统计指标和终止原因均来自 GSR 经 analyzer 生成的 Analysis，不能由 DisplayConfig 覆盖。`result_item_name` 只控制展示名称，单位、说明与分析图参数均不改变 Analysis 中的基础统计指标与分位数读数。

桌面端的「完整画面」与「图表预览」共享同一 GSR 会话与同一份内存草稿。Rust 宿主通过 worker 调用 `gachasimulate-engine` analyzer 并校验 Analysis。无论是在「完整画面」原位编辑当前图可见的文本字段、在结果可视化顶栏切换画布主题，还是在「图表预览」右侧检查器调整分析图参数，均只更新内存草稿并跨视图实时预览画面效果，不自动写盘。编辑态实时预览允许 `result_item_name` 暂为空字符串，避免用户清空重填时中断输入；仅在用户显式触发保存（顶栏「保存」/`Ctrl+S`、「完成编辑」或导出前的保存等待队列）时，才校验 `result_item_name` 非空、全部图表参数合法性与 16 MiB 序列化上限，不合法时展示错误提示并中止保存，通过后写临时文件并原子替换目标 sidecar。

重新打开结果时只从 sidecar 恢复展示配置，分析数据从 GSR 重新获取；打开阶段若 sidecar 非法则拒绝载入且不自动覆盖，而在已打开会话中执行保存时不重读磁盘上的旧内容，直接原子写入当前有效配置。

存在未保存草稿或保存错误时，用户可随时点击「放弃更改」（编辑态无改动时为「退出编辑」），仅在前端重置本地内存草稿并恢复最近一次成功载入或保存的展示配置，不向宿主发送 IPC 请求，保留磁盘上已有 sidecar；保存失败后同样保留草稿供重试或显式放弃。交互流程见 [Workbench Design](WORKBENCH_DESIGN.md#交互与状态反馈)。

未有 sidecar 时，`theme` 默认继承打开结果时当前工作台解析后的明暗主题（`"dark"` 或 `"light"`；工作台设为“跟随系统”时取当时的系统明暗解析值；未显式传入默认主题的宿主直调场景回退为 `"dark"`），标题、副标题和目标分别默认为“标题待填写”“副标题待填写”和“目标待填写”，`result_item_name` 默认取自 `Analysis.result_item.name`，`result_item_unit` 默认为空字符串，`charts` 按上表默认值初始化。保存后 `theme` 持久化写入 sidecar；已有 sidecar 时完整恢复其中的 `theme`、原文与参数，不再受后续工作台主题变更影响。

DisplayConfig sidecar 使用独立的 16 MiB 大小上限。视图模型只在内存中合并已校验的 `Analysis + DisplayConfig`，不将 Analysis 写入 sidecar，也不修改 GSR。

## 校验与兼容边界

JSON Schema（[`display_config.schema.json`](schemas/display_config.schema.json)）定义字段、类型、必填项、枚举及数值范围约束。运行时前端 `validate_display_config` 是零 `eval` 的 TypeScript 校验函数，按该 Schema 契约在外部读取与提交保存边界逐项校验输入（编辑态实时预览放宽为允许 `result_item_name` 暂为空字符串）；Rust 宿主在读取和保存 sidecar 时同样执行完整结构（`deny_unknown_fields`）、枚举、`bin_width` 安全正整数范围与 16 MiB 上限校验；TypeScript 类型是消费方的静态视图，不独立定义格式。

DisplayConfig v1、v2 及未知字段均按非法配置拒绝，不做隐式兼容、迁移或自动改写。需要兼容时，应明确修改契约与迁移策略。

修改输入结构时，同步更新 Schema、零 `eval` 运行时校验函数、TypeScript 类型、Rust 桌面契约、共享 fixture 和相关测试。结果会话和共享视图模型边界见 [Architecture](../ARCHITECTURE.md#可视化与导出)，检查范围见 [Development Checks](DEVELOPMENT_CHECKS.md)。
