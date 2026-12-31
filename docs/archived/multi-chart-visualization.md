# 多图表可视化与静态核心结果图开发归档

**状态：已完成并归档。** 分支 `feat/multi-chart-visualization` 从 `main@5b94cfa` 建立，全部四阶段实现、文档同步、视觉验收与安装版 4K 导出验收均已完成。

长期维护的契约、视觉规范、工作台交互与架构入口已同步至常驻文档：[DisplayConfig](../DISPLAY_CONFIG.md)（Schema 见 [display_config.schema.json](../schemas/display_config.schema.json)）、[Visualization Design](../VISUALIZATION_DESIGN.md)、[Workbench Design](../WORKBENCH_DESIGN.md)、[Architecture](../../ARCHITECTURE.md) 与 [README](../../README.md)。

## 交付范围与关键设计决策

- **四图分工与静态默认入口**：可视化由 1 张静态「核心指标总览（`summary`）」与 3 张动态分析图（累计分布 `cdf`、概率分布 `pmf`、条件达成率 `hazard`）组成。打开结果默认进入纯静态 `summary`，承接核心 KPI 卡片、几何分位跨度标尺、五列分位索引与全宽达成路径分布，导出仅支持单帧 4K PNG 且跳过 33 MiB WebView2 共享帧槽；3 张动态图共用「宽主图 + 精简右侧摘要栏」骨架并按 60 FPS、第 57 帧终态确定性渲染。
- **保持两文件模式，不改动 GSR v3 与 Analysis JSON**：不修改 `gachasimulate-engine` 与 `gachasimulate-types` 的持久化契约。在 `src/visualize/data/` 基于既有 `Analysis` 单遍派生全部数据模型：利用 `MAX_RUNS = 1_000_000_007` 远小于 IEEE 754 `f64` 精度的前提，对安全整数范围内的 `runs` 零误差还原单点命中数与幸存样本数，超安全整数人工夹具自动回退浮点差分，并按 `chart_points` 与参数在渲染层做 WeakMap 派生缓存。
- **DisplayConfig v3 破坏性切换**：严格拒绝 v1 / v2 sidecar 与未知字段，不做隐式迁移或双读。顶层保留 5 个跨图共享文本字段，各图独立 `note` 与分析图参数收纳于严格类型化的 `charts.{summary, cdf, pmf, hazard}`。当前查看的图表类型 `active_chart` 仅作为非持久化会话状态（默认 `summary`），仅在确认载入新结果时重置，切换图表不触发写盘。
- **原位编辑与调参分层**：
  - 「完整画面」编辑态只为当前图可见文本字段生成原位输入框（`summary` / `cdf` / `pmf` 6 项；`hazard` 主读数为 `%`，省略 `result_item_unit` 与页头累计总量行，仅 5 项），不堆叠参数控件。
  - 分析图可调参数（`x_range`、`markers`、`bin_width`、`show_reference_lines`、`show_confidence_band`、`show_low_sample_tail`）集中于「图表预览」右侧检查器，自定义 `bin_width` 通过本地字符串态校验安全正整数后才写入草稿。
  - 文本与参数修改共享同一内存草稿、深比较脏计数、顶栏显式保存（`Ctrl+S`）/ 放弃与导出前 `wait_for_saves` 冻结快照（同时冻结 `CurveViewModel` 与 `chart_type`）。
- **视觉与数学不变量**：
  - 四张图表全部使用零渐变平涂填充，彻底消除 8-bit H.264 视频色带；单遍 `compute_top_meta_layout` 复用页头布局，保证导出跳过编辑框矩形计算时与交互渲染逐帧一致；空 `note` 仅在编辑态（`reserve_note_slot: true`）预留底栏高度，正常展示与导出自动扩展主体绘图区。
  - PMF 在 `x_range`（`p995` / `p99`）截断下严格以完整 `runs` 为分母（绝不重新归一化为 100%），并在图头与右栏明示尾外占比；支持自动 GCD 精确离散、友好 `BigInt` 自动分箱与手动整数箱宽。
  - Hazard 纵轴始终锚定可靠幸存样本区峰值（即使开启低样本虚线尾部也不放大纵轴压扁低概率基线区），单点常量分布触发居中中性提示护栏；Wilson 95% 置信带与低样本虚线尾部严格在第 48–54 帧（主曲线绘制完成后）淡入。

## 关键提交

- `8311dcc` / `5aaefe0` / `810a431` / `bfbc871`：DisplayConfig v3 契约与 Rust/TS 校验升级，精确 PMF / Hazard / `x_range` 派生模型与数据层测试。
- `82cd2b7` / `fe894e8` / `605f56c`：四图共享 Canvas 2D 渲染器、WeakMap 派生缓存、零渐变平涂与 `u64::MAX` 侧栏自适应。
- `0901ffe` / `9793846`：工作台图表切换、预览检查器调参、非编辑态脏状态保存、图表感知 4K 导出与安装版冒烟脚本更新。
- `e139d1b` / `e9000e0`：五份常驻文档同步。
- `9e37aea`：视觉验收回归修复（PMF 侧栏底注不截断、Hazard 低样本尾部起点标牌靠右自动左翻、1280×720 顶栏脏态模拟次数不截断）。

## 最终验收结果

在 Windows x64 原生环境对 `feat/multi-chart-visualization`（`9e37aea` 及归档前完整合并树）完成全部检查与真机打包验收：

- **前端与文档检查**：`pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run test:visualize`（37/37）、`pnpm run test:desktop`（42/42）、`pnpm run build:tauri:renderer`、`pnpm run test:markdown:links`（1/1）全部通过。
- **Rust 工作区检查**：`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`（184 passed，0 failed，4 env-gated ignored）全部通过。
- **视觉与打包验收**：在 `1280 × 720` 浅色/深色工作台下通过 Playwright 实机截图复核四张图完整画面、原位编辑态（6 项 / 5 项）、预览参数检查器、退化分布、重尾截断与 4 张真实 `3840 × 2160` PNG；`pnpm run package:tauri:win`、`pnpm run test:package:tauri:win` 与 `pnpm run test:installed:ui` 全部通过（覆盖全新 NSIS 安装、内置字体就绪、DisplayConfig v3 原位编辑保存、静态 `summary` 仅 PNG 4K 导出以及动态 `cdf` 真实 4K 60 FPS H.264 MP4 + PNG 导出与 `ffprobe` 校验）。

## 后续迭代记录（发布前补充）

在首轮归档（`765b630`）之后、合并发布 `0.6.0` 之前，本分支继续完成了画布双主题、PMF 精确离散度与视觉体系重构：

- **DisplayConfig v3 纳入独立画布主题与默认拾取目录（`dab4e81` / `d9b8a87`）**：趁 `v3` 尚未正式发布，将顶层 `theme: "dark" | "light"` 直接并入 `v3` 必填契约（避免后续再升 `v4`）。无 sidecar 时默认继承打开结果时的工作台明暗解析值，保存后随 sidecar 独立持久化且不再受工作台主题切换影响；同时让 GSR 文件选择器默认定位于当前结果目录或 `<data_root>/results` 并绑定父窗口。
- **PMF 精确总体标准差与大整数数值稳定（`78f3c2e`）**：为 PMF 补充基于完整未截断离散分布的总体标准差（`STD`）与变异系数（`CV`），以首个正权重观测点为锚点做平移不变 `BigInt` 中心矩累加（超安全整数大样本回退偏移浮点并按比值归一化），规避 `u64::MAX` 跨度下的灾难性抵消与溢出。
- **3D 语义建筑雕塑与工作台冷石板视觉统一（`78f3c2e` 及后续提交）**：画布指标卡装饰由首版通用 3D 切面八面体晶体进一步演进为 9 种与统计语义一一对应的 2:1 等轴建筑雕塑（`motif_3d.ts`，第 `30–48` 帧液压抬升入场、全平涂零渐变防 H.264 色带）；工作台同步统一冷石板中性色与表面深度极性（内凹槽道 / 抬升面板），并修正紧凑缩放下原位编辑浮层防重叠与模拟轨道八面体投影光照。
