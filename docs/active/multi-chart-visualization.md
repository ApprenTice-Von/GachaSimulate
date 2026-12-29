# 多图表可视化与静态核心结果图开发计划

**状态：已定稿，待实施。** 分支 `feat/multi-chart-visualization` 从 `main@5b94cfa` 建立。

本计划在现有 [GSR](../GSR.md) 与 [Analysis](../ANALYSIS.md) 能力之上，将结果可视化扩展为 **1 张静态结果总览图（`summary`）+ 3 张动态分析图（累计分布 `cdf`、概率分布 `pmf`、条件达成率 `hazard`）**，同步将 [DisplayConfig](../DISPLAY_CONFIG.md) 升级至 v3 以支持按图取用展示字段与图专属参数，并保持一份结果由两个文件（`*.gsr` + 单份 `*.visualize.json`）驱动全部画面的能力。

## 已确定的边界

- **保持两文件模式，不改动 GSR 与 Analysis 契约**：不修改 `gachasimulate-engine`、`gachasimulate-types` 的 GSR v3 与 Analysis JSON 格式，也不做按终止原因拆分的细化路径分析。4 张图的数据全部在 `src/visualize/` 内由现有 `Analysis` 单遍派生。
- **静态结果图独立于 3 张分析图，且作为默认入口**：打开结果时默认进入静态「核心指标总览（`summary`）」；该图不做动画、不做复杂曲线，承接核心结论数值、分位跨度标尺与达成路径分布。3 张动态分析图（`cdf`、`pmf`、`hazard`）回归曲线与分布本身。
- **图表选择不持久化**：当前查看的图表类型仅作为前端会话状态（默认 `summary`，切换不触发写盘），同一份结果可随时在 4 张图间切换并各自导出 4K 素材。
- **展示字段按图取用，专属参数纳入 `.visualize.json`**：`.visualize.json` 合并保存共享展示字段与各图专属字段（含各图独立说明与分析图可调参数）。每张图只渲染与自身语义匹配的字段；「完整画面」编辑态只为当前画面可见的文本字段生成原位输入框；**分析图可调参数现阶段仅在「图表预览」右侧检查器提供调整入口**，沿用统一草稿、脏状态提示与显式保存/放弃流程写回同一份 sidecar。
- **DisplayConfig v3 破坏性切换**：严格延续 [DisplayConfig](../DISPLAY_CONFIG.md) 契约边界，v1 / v2 sidecar 直接拒绝，不做隐式兼容、自动迁移或双读。
- **沿用既有视觉与性能不变量**：深紫黑画布（`3840 × 2160`）、`BigInt` 精确刻度与坐标映射（支持至 `u64::MAX`）、零渐变平涂填充（避免 8-bit H.264 色带）、随包字体就绪后测量、`0–59` 帧（第 57 帧终态）确定性动画与 WebView2 SharedBuffer 4K 导出边界。

## 数据契约设计：DisplayConfig v3

sidecar 大小上限仍为 16 MiB，原子替换写盘与校验边界不变。顶层保留跨图共享的 5 个通用文本字段，各图专属说明与可调参数收纳在严格类型化的 `charts` 对象下，Rust 与 TypeScript 双端继续启用未知字段拒绝（`deny_unknown_fields`）：

```json
{
  "display_version": 3,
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

### 字段校验约束

- `display_version`：固定整数 `3`（拒绝 `1`、`2` 及其他值）。
- `result_item_name`：提交保存与外部读取时必须为非空字符串（前端编辑态实时预览允许暂为空字符串）；其余字符串字段（`title`、`subtitle`、`target`、`result_item_unit`、各 `charts.*.note`）允许为空字符串。
- `charts.cdf.x_range` 与 `charts.pmf.x_range`：枚举 `"all" | "p995" | "p99"`（默认 `"all"`）。
- `charts.cdf.markers`：枚举 `"all" | "key" | "none"`（默认 `"all"`）。
- `charts.pmf.bin_width` 与 `charts.hazard.bin_width`：`null`（自动分箱 / 离散精确）或安全正整数 `1..=9_007_199_254_740_991`。
- `charts.pmf.show_reference_lines`、`charts.hazard.show_confidence_band`、`charts.hazard.show_low_sample_tail`：布尔值。

### 各图字段消费与调整入口矩阵

| 字段 | 核心指标总览 (`summary`) | 累计分布 (`cdf`) | 概率分布 (`pmf`) | 条件达成率 (`hazard`) | 调整入口 |
| --- | --- | --- | --- | --- | --- |
| `title` / `subtitle` | 页头左侧 | 页头左侧 | 页头左侧 | 页头左侧 | 完整画面原位编辑 |
| `target` | 页头右侧 | 页头右侧 | 页头右侧 | 页头右侧 | 完整画面原位编辑 |
| `result_item_name` | 页头累计行 | 页头累计行 + 横轴 | 页头累计行 + 横轴 | 页头指标行 + 横轴 | 完整画面原位编辑 |
| `result_item_unit` | 指标与累计行 | 右栏与累计行 | 右栏与累计行 | 不展示（主读数为 `%`） | 完整画面原位编辑 |
| `charts.<id>.note` | 底部说明 | 底部说明（空时不占位） | 底部说明（空时不占位） | 底部说明 | 完整画面原位编辑 |
| `x_range` | — | 截断极非离群尾部 | 截断尾部并重算自动箱宽 | — | 仅图表预览检查器 |
| `markers` | — | 全部 / 仅核心 / 无标记 | — | — | 仅图表预览检查器 |
| `bin_width` | — | — | 自动或固定整数箱宽 | 自动或固定整数箱宽 | 仅图表预览检查器 |
| `show_reference_lines` | — | — | 叠加 P50/MEAN/P95 垂线 | — | 仅图表预览检查器 |
| `show_confidence_band` | — | — | — | Wilson 95% 置信带开关 | 仅图表预览检查器 |
| `show_low_sample_tail` | — | — | — | 低样本尾部截断或虚线 | 仅图表预览检查器 |

## 四张画面的设计与数学不变量

### 精确频次还原与共用截断口径

- **精确整数频次**：[result.rs](../../crates/gachasimulate-types/src/result.rs) 限定 GSR `MAX_RUNS = 1_000_000_007`（远小于 IEEE 754 `f64` 53 位尾数精度）。在 `src/visualize/data/` 单遍建模时，对 `runs <= Number.MAX_SAFE_INTEGER` 通过 `Math.round(cumulative[i] * Number(runs))` 零误差还原整数累计频次、单点命中数 $c_i$ 与进入该点前的幸存数 $N_{\text{surv}, i}$；超安全整数的人工 fixture 自动回退为浮点差分与 `BigInt` 坐标映射。
- **横轴范围截断（`x_range`）**：仅影响绘图横轴可视上限，不改变任何统计读数（`P50 / MEAN / P95 / MAX` 仍来自完整 `Analysis`）。
  - `"all"`：完整 `[0, MAX]`；
  - `"p995"` / `"p99"`：取满足 `cumulative[i] >= 0.995`（或 `0.99`）的首个观测值作为截断上限 $v_{\text{clip}}$；若 $v_{\text{clip}} = v_{\max}$ 则与 `"all"` 等价，不显示截断提示；若 $v_{\text{clip}} < v_{\max}$，在绘图区右上角副标明确标注截断口径（如 `横轴至 P99`），避免读者误将右边界当作 `MAX`。

### 画面一：核心指标总览（`summary`，默认入口，纯静态）

- **布局（`3840 × 2160`）**：共享页头与底部 `charts.summary.note`；主体分为三层：
  1. **上区（约 40% 高度）**：三列等宽大号 `SemiBold` 指标卡，突出 `P50`（金色）、`MEAN`（紫色，附 `MEAN_LEVEL` 即“≤ 均值占比”）、`P95`（浅蓝）。
  2. **中区（约 36% 高度）**：上方为纯几何水平分位跨度标尺（沿 `MIN — MAX` 标出 `P25–P75` 主体粗段与 `P5 / P50 / MEAN / P95` 锚点，无复杂曲线）；下方为单行五列大字索引（`MIN / P5 / P25 / P75 / MAX`）。
  3. **下区（约 24% 高度）**：全宽 `达成路径分布` 斜切分段条与图例（复用 `pk_segments` 翠绿至深青色阶；单原因同样规整展示 `100%`）。
- **静态与导出约束**：无入场动画，工作台隐藏/禁用「重播动画」；「导出素材」默认仅勾选 `PNG` 并禁用 `MP4`（提示“静态图表仅支持 PNG 静帧”），直接走单帧 PNG 路径，不分配 33 MiB WebView2 共享帧槽。

### 画面二：累计分布图（`cdf`，动态，曲线主导重构）

- **布局重构**：移除原完整画面底部的 `达成路径分布` 区域与右侧长索引表，将纵向高度释放给 CDF 主绘图区；右侧精简为仅保留 `P50 / MEAN / P95` 三项核心读数 + 底部紧凑 `MIN – MAX` 跨度，同时适度增宽绘图区。
- **可调参数（预览检查器调整，持久化至 `charts.cdf`）**：
  - `x_range`（`"all" | "p995" | "p99"`）：解决无保底或重尾池极少数离群最大值将 99% 主体压扁在左侧的问题；截断时自动隐藏越界标记（如 `MAX`），并在可视阶梯上保持 P50/P95 跨越揭示帧与画笔同步；
  - `markers`（`"all" | "key" | "none"`）：`"all"` 展示完整 8 项标记；`"key"` 仅保留 `P50 / MEAN / P95` 三大核心标记与参考线（解决窄跨度/陡坡保底池标记拥挤问题）；`"none"` 输出纯净阶梯曲线。
- **保留与复用**：保留 0.5px 像素列高基数抽稀、5%/95% 参考虚线与第 57 帧终态动画；完整画面与独立预览通过参数化绘图盒共用底层绘图函数。

### 画面三：概率分布图（`pmf`，动态）

- **布局**：与重构后的 `cdf` 共用同一套「大主图 + 精简右侧对照栏」骨架。
- **可调参数（预览检查器调整，持久化至 `charts.pmf`）**：
  - `bin_width`（`null` 或正整数）：`null` 时在当前可视区间内先检测相邻 `values` 差值的 `BigInt` 最大公约数 $g$，若步数 $\le 120$ 进入**精确离散柱状模式**（逐点对齐步长 $g$），否则复用 [ticks.ts](../../src/visualize/canvas/ticks.ts) 的 `BigInt` 友好步长自动等宽分箱；手动指定正整数 $\Delta$（预览检查器提供 `自动 / 1 / 5 / 10` 快捷预设与自定义正整数输入）时按固定箱宽聚合，右上角副标明示 `箱宽 = Δ`；
  - `x_range`（`"all" | "p995" | "p99"`）：按可视区间重算自动箱宽并聚焦主体峰值，但**所有柱高严格以完整 `runs` 为分母（绝不重新归一化为 100%）**，截断时副标同时注明尾外占比（如 `显示至 P99 · 尾外 0.9%`）；
  - `show_reference_lines`（布尔，默认 `true`）：控制是否叠加 `P50 / MEAN / P95` 细垂线参考。
- **标注与右侧栏**：图内突出标注 **众数 / 峰值区间（MODE）及其占比**；右侧栏展示 `MODE`（峰值位置与占比）、`IQR`（`P25 – P75` 区间与跨度）、`MEAN / P50` 偏态对照及当前分箱口径。
- **60 帧动效**：框架与坐标入场（0–16 帧）→ 柱体自左向右平滑升起（16–48 帧）→ 峰值标牌与参考垂线淡入（36–55 帧）→ 第 57 帧到达终态。

### 画面四：条件达成率曲线（`hazard`，动态）

- **数学口径**：在单步或箱宽 $\Delta$ 上计算条件达成率 $H(b_j) = P(X \in b_j \mid X \ge b_{j,\text{start}}) = c_j / N_{\text{surv}, j}$，并由 $(c_j, N_{\text{surv}, j})$ 解析计算 **Wilson 95% 置信区间**（闭式解）。
- **可调参数（预览检查器调整，持久化至 `charts.hazard`）**：
  - `bin_width`（`null` 或正整数）：自动选择单步或友好整数箱宽，或由用户在检查器手动指定箱宽聚合降噪（如按 `5 / 10` 抽聚合）；
  - `show_confidence_band`（布尔，默认 `true`）：控制是否绘制纯色低透明 Wilson 95% 置信区间带；
  - `show_low_sample_tail`（布尔，默认 `false`）：高置信区定义为幸存样本满足 $N_{\text{surv}, j} \ge \max(200, \lceil 0.005 \cdot N \rceil)$（总模拟次数不足 200 时放宽至幸存数 $\ge 20$ 并注明样本偏小）。`false` 时在可靠上限截断并标注“低样本尾部”；`true` 时改用弱化虚线续绘低样本尾部，避免将 `MAX` 处的单个剩余样本误读为 100% 硬保底。
- **坐标、降级与右侧栏**：纵轴按可靠区峰值自适应上限（含 100% 硬顶则展至 100%，否则留白使 1% 级无保底概率同样清晰）；常量或观测点不足 2 个时，绘图区展示清晰中性提示，不绘制失真曲线。右侧栏展示 **前段基线率**、**可靠段峰值**、**可靠分析上限**及口径注记。
- **60 帧动效**：框架与坐标入场（0–16 帧）→ 主线自左向右绘制（16–48 帧）→ Wilson 置信带与尾部虚线在主线完成后淡入（48–54 帧，不早于主线剧透形态）→ 峰值/截断标注淡入（38–55 帧）→ 第 57 帧到达终态。

## 阶段一　契约升级与核心数据模型

- [ ] 更新 [display_config.schema.json](../schemas/display_config.schema.json) 至 `DisplayConfig v3`（含 `charts.{summary, cdf, pmf, hazard}` 全量类型与范围约束，严格 `additionalProperties: false`）。
- [ ] 同步更新 Rust 契约与宿主：[results.rs](../../crates/gachasimulate-desktop-contract/src/results.rs)（`DISPLAY_CONFIG_VERSION = 3`、严格类型化的 `DisplayFields` / `ChartDisplayConfigs` 及默认值）、[results.rs](../../crates/gachasimulate-host/src/results.rs)、共享 fixture（`crates/gachasimulate-desktop-contract/fixtures/`）与单测 [contract.rs](../../crates/gachasimulate-desktop-contract/tests/contract.rs)（明确覆盖拒绝 v1 / v2、非法枚举、非法 `bin_width` 与 16 MiB 上限）。
- [ ] 同步更新前端类型与校验层：[display_config.ts](../../src/visualize/types/display_config.ts)、[validate_display_config.ts](../../src/visualize/data/validate_display_config.ts)、[result_editor.ts](../../src/shared/result_editor.ts)、[tauri_desktop_contract.ts](../../src/shared/tauri_desktop_contract.ts) 及示例夹具 [example_display.json](../../src/visualize/fixtures/example_display.json)。
- [ ] 在 `src/visualize/data/` 扩展精确分布派生模块（保留 `prepare_curve_data` 与 `BigInt` 单遍解析优势）：
  - 精确整数频次 / 幸存数还原与超安全整数回退；
  - `x_range` 截断上限求解（`"all" | "p995" | "p99"`）；
  - PMF 离散 GCD 步长对齐、自动/手动 `BigInt` 等宽分箱、未重归一化尾外占比、众数与 IQR 计算；
  - Hazard Rate 单步/分箱条件概率、Wilson 95% 置信区间、可靠尾部截断与退化分布判定。
- [ ] 补齐数据层单元测试（覆盖单点常量、等步长如 160 倍数、双峰分布、硬保底尖峰、重尾 `p99/p995` 截断、手动 `bin_width`、大整数 `u64::MAX` 与极小样本量）。

## 阶段二　共享 Canvas 2D 渲染器与四图场景

- [ ] 抽离 [scene.ts](../../src/visualize/canvas/scene.ts) 与 [layout.ts](../../src/visualize/canvas/layout.ts) 的公共绘制基础设施：共享页头（支持 `hazard` 省略累计总量行与单位）、共享底部说明（空串不占位）、公共面板角标与坐标轴/刻度工具，并将绘图盒尺寸参数化以同时服务完整画面与独立图表预览。
- [ ] 实现统一场景渲染入口 `render_visualize_scene(ctx, data, { chart_type, ... })` 与独立预览入口 `render_chart_preview(ctx, data, { chart_type, ... })`：
  - `summary`：静态核心指标总览（核心三指标卡 + 几何分位跨度标尺 + 五列大字索引 + 全宽达成路径分布，忽略 `elapsed_ms` 始终输出静态画面）；
  - `cdf`：重构为曲线主导版（移除底部路径条与右侧长表、扩大绘图区、精简右侧 `P50 / MEAN / P95` 锚点栏），完整支持 `x_range` 截断与 `markers` 三档切换及同步跨越帧揭示动效；
  - `pmf`：离散柱状 / 等宽直方图、MODE 峰值标牌、`show_reference_lines` 开关、`x_range` 截断与尾外占比标注、形态右侧栏及 60 帧波浪升起动效；
  - `hazard`：条件达成率曲线、`show_confidence_band` Wilson 置信带、`show_low_sample_tail` 截断/虚线切换、基线与峰值右侧栏、退化提示及 60 帧动效。
- [ ] 将 `EditableFieldRectMap` 升级为按图返回当前画面实际可见文本字段的映射（例如 `hazard` 不返回 `result_item_unit`，各图底部说明映射到对应的 `charts.<id>.note`），保证编辑框定位、字体测量与省略号截断严格一致且无重叠。
- [ ] 扩充 [canvas_scene.test.ts](../../src/visualize/test/canvas_scene.test.ts)，覆盖 4 张图的完整画面与预览渲染、各项参数组合、`0/30/57/59` 帧终态一致性与编辑框边界断言。

## 阶段三　工作台切换、原位编辑、预览调参与 4K 导出

- [ ] 升级 [tauri_result_session_controller.ts](../../src/renderer/tauri_result_session_controller.ts)：
  - 支持嵌套 `DisplayConfig v3` 草稿更新、递归深比较脏计数、显式保存（`Ctrl+S`）与前端本地放弃草稿；
  - 维护会话内非持久化的当前图表状态 `active_chart: "summary" | "cdf" | "pmf" | "hazard"`，载入新结果时默认重置为 `"summary"`；
  - 保证 `session.preview` 在「图表预览」与「完整画面」间实时共享，使预览页调整参数后切换回完整画面立即所见即所得，点击导出前仍由 `wait_for_saves` 统一持久化后再冻结导出快照。
- [ ] 更新 [TauriResultVisualizePage.tsx](../../src/renderer/pages/TauriResultVisualizePage.tsx) 与 [CanvasSceneViewport.tsx](../../src/renderer/components/CanvasSceneViewport.tsx)：
  - 顶栏增加分组切换 `[核心指标] | [累计分布 | 概率分布 | 条件达成率]`（编辑态禁用切换，与 `[完整画面 | 图表预览]` 保持一致）；
  - 静态图 `summary` 下禁用/隐藏「重播动画」并跳过 `requestAnimationFrame` 播放循环；
  - 「完整画面」原位编辑仅渲染当前图返回的可见文本字段 `<input>`，不放置参数控件；
  - 当在「图表预览」修改了图表参数导致存在未保存草稿（或保存失败）时，顶栏直接展示脏状态计数与「放弃更改」「保存（`Ctrl+S`）」操作，确保预览调参无需先切入文本编辑态即可独立保存或回退。
- [ ] 更新 [TauriChartPreviewPage.tsx](../../src/renderer/pages/TauriChartPreviewPage.tsx) 与 [CanvasChartPreview.tsx](../../src/renderer/components/CanvasChartPreview.tsx)：
  - 右侧检查器「图表类型」列表与 `active_chart` 双向同步，分组展示「结果总览（静态）」与「分析图表（CDF / PMF / 条件达成率）」；
  - 在检查器新增「图表参数」分区（按当前分析图展示对应控件：`cdf` 提供横轴范围与标记层级；`pmf` 提供分箱步长、横轴范围与参考垂线开关；`hazard` 提供分箱步长、Wilson 置信带与低样本尾部开关；`summary` 隐藏参数区）；
  - 同步展示当前图表的上下文读数摘要，保留一键复制读数。
- [ ] 升级导出流水线（[TauriWorkbenchApp.tsx](../../src/renderer/TauriWorkbenchApp.tsx)、[TauriExportWorkflow.tsx](../../src/renderer/TauriExportWorkflow.tsx)、[tauri_export_workflow_controller.ts](../../src/renderer/tauri_export_workflow_controller.ts)、[tauri_export_runner.ts](../../src/renderer/tauri_export_runner.ts)、[ExportDialogs.tsx](../../src/renderer/ExportDialogs.tsx)）：
  - 导出启动前等待 `wait_for_saves` 完成并同时冻结 `CurveViewModel` 快照与 `chart_type`，后续切图或切页不影响后台导出；
  - 导出弹窗默认文件名按当前图表追加后缀（`<stem>_summary` / `<stem>_cdf` / `<stem>_pmf` / `<stem>_hazard`）；
  - 当前图表为静态 `summary` 时，默认仅勾选 `PNG` 且禁用 `MP4` 复选框，复用单帧 PNG 路径。
- [ ] 同步更新桌面单测（[tauri_desktop_contract.test.ts](../../src/shared/tauri_desktop_contract.test.ts)、[tauri_workbench.test.ts](../../src/renderer/tauri_workbench.test.ts)、[tauri_export_workflow.test.ts](../../src/renderer/tauri_export_workflow.test.ts)、[canvas_scene_viewport.test.ts](../../src/renderer/canvas_scene_viewport.test.ts)）与安装版冒烟脚本 [verify_tauri_installed_workbench.mjs](../../scripts/verify_tauri_installed_workbench.mjs)（验证默认进入 `summary` 静态页、原位编辑保存 `DisplayConfig v3`、静态 `summary` 仅 PNG 导出，以及切换至 `cdf` 执行 4K MP4 + PNG 导出）。

## 阶段四　文档同步、全量验收与归档

- [ ] 同步更新常驻文档：[DisplayConfig](../DISPLAY_CONFIG.md)、[Visualization Design](../VISUALIZATION_DESIGN.md)、[Workbench Design](../WORKBENCH_DESIGN.md)、[Architecture](../../ARCHITECTURE.md)，并按用户可见操作变化更新 [README](../../README.md)。
- [ ] 按 [Development Checks](../DEVELOPMENT_CHECKS.md) 在 Windows x64 原生环境执行完整检查矩阵：
  - 前端与契约：`pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run test:visualize`、`pnpm run test:desktop`、`pnpm run build:tauri:renderer`、`pnpm run test:markdown:links`；
  - Rust 工作区：`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`；
  - 打包与视觉验收：检查 4 张图在 1280×720 浅色/深色工作台下的布局层级与裁切，在本地验证真实 4K PNG（`summary`）与 60 FPS MP4（`cdf` / `pmf` / `hazard`）导出成品及 `pnpm run test:installed:ui`。
- [ ] 验收完成后，提炼关键决策与验收结果并将本计划精简归档至 `docs/archived/`，同步复核链接。
