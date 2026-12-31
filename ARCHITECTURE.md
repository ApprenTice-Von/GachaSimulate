# Architecture

从下面的代码地图定位模块。跨进程的数据格式、版本和维护入口列在[契约索引](#契约索引)中。

## 鸟瞰

GachaSimulate 用 Rust 从内存 YAML 快照编译有类型的模拟程序，在独立 `gachasimulate-worker` 子进程中执行多线程 Monte Carlo 模拟、流式写出分块 GSR 并分析生成 `Analysis` JSON。Tauri v2 桌面宿主负责系统对话框、配置仓库、进程生命周期、sidecar 读写和 FFmpeg 导出提交；React + TypeScript 工作台使用共享 Canvas 2D 场景承担多图表预览、结果可视化、原位编辑、参数调整与 4K 逐帧导出。

```text
YAML Snapshot -> gachasimulate-config -> CompiledProgram -> gachasimulate-engine (simulate -> Chunked GSR -> analyze) -> Analysis
Analysis + DisplayConfig v3 -> CurveViewModel (BigInt) -> Shared Canvas 2D Scene (summary / cdf / pmf / hazard) -> Tauri Preview / Interactive / 4K PNG & MP4 Export
```

## 代码地图

- `crates/gachasimulate-types/`：保持跨平台（含 Linux/Ubuntu）可编译；定义共享领域类型、编译程序数据结构、GSR v3 / Analysis 类型与常量。
- `crates/gachasimulate-config/`：保持跨平台（含 Linux/Ubuntu）可编译；提供 YAML 校验、内存快照编译与配置仓库协议校验（同时供配置仓库打包工具引用；可选 `zip` 特性提供内存 ZIP 解包与快照提取）。
- `crates/gachasimulate-engine/`：按全局种子与 run 序号派生确定性随机流的模拟执行器、有界窗口分块调度器、顺序写入的分块 GSR v3 编解码器与流式单遍分析器（含 64 MiB 下界早停与单次有界 JSON 序列化 `analyze_gsr_file_with_json`）。
- `crates/gachasimulate-cli/`：独立命令行入口，支持脱离桌面运行编译、模拟与分析。
- `crates/gachasimulate-desktop-contract/`：前后端共用的桌面命令、事件、`DisplayConfig v3`、导出协议与共享 JSON fixture。
- `crates/gachasimulate-config-store/`：官方 HTTPS 目录刷新（Windows Schannel，HTTP 429 / 非 2xx 直接报错不做自动休眠重试）、ZIP 下载校验（内存解压并通过完整校验后再写入暂存目录并原子切换，不维护 WAL 事务日志或重解析点拒绝锁）、跨进程根目录锁（`.store.lock`）与有界本地目录扫描（最多 64 文件、单文件 ≤ 1 MiB）。
- `crates/gachasimulate-host/`：独立 `gachasimulate-worker` 子进程宿主、`SimulationHost`（O(1) 临时 GSR 头尾复核与启动时陈旧临时文件清理）、`ResultSessionHost`（默认 GSR 选择目录解析、两阶段会话确认与原子 sidecar 读写）以及 `ExportHost`（合并后的 `select_export_destination` 握手、FFmpeg `rawvideo` 编码、`.partial` 写后直接原子替换提交与尽力临时文件清理）。
- `src-tauri/`：最小权限 Tauri v2 壳（29 个 `AppManifest` ACL 命令、严格无 `'unsafe-eval'` CSP、按数据目录作用域隔离的 Windows 单实例唤醒与启动错误弹窗、本地轮转日志、窗口状态恢复、`.gsr` 命令行/拖放打开、WebView2 `SharedFrameBuffers` 4K RGBA 零拷贝传输、原生对话框与有限超时非阻塞关闭流程）。
- `src/shared/`：TypeScript 桌面契约、导出契约、展示字段辅助（`result_editor.ts`）与用户输入边界校验器（与 Rust fixture 保持对齐；内部可信 IPC 响应与事件不做逐字段运行时重验）。
- `src/visualize/`：平台无关的 `Analysis` / `DisplayConfig v3` 校验、单遍 `BigInt` 曲线与分布派生模型（`data/curve_model.ts`、`distribution.ts`、`pmf.ts`、`hazard.ts`）、共享动画时间轴（`animation/`）与共享双主题 Canvas 2D 场景（`canvas/`，含 `geometry_3d.ts`、`motif_3d.ts`、`summary_chart.ts`、`cdf_chart.ts`、`pmf_chart.ts`、`hazard_chart.ts`、`derivation_cache.ts` 及 `0.5px` 像素列高基数 CDF 折线抽稀）。
- `src/renderer/`：React 工作台与 Tauri 客户端适配。`pages/` 承载模拟、配置仓库、结果可视化（含完整画面与图表预览视图）和设置页；`tauri_result_session_controller.ts` 管理两阶段结果会话、统一 `DisplayConfig v3` 草稿队列与非持久化当前图表状态；`TauriExportWorkflow` 与 `TauriExportRunner` 在应用顶层持有独立于页面挂载状态的离屏 Canvas 导出帧泵与 WebView2 共享缓冲区注册表。
- 正式配置由 `GachaSimulate-Configs` 维护，不纳入主仓库运行时目录。

## 桌面配置与存储

Tauri 宿主在应用本地数据目录 `<data_root>`（可通过 `GACHASIMULATE_DATA_DIR` 覆盖）下管理桌面数据：已安装配置位于 `configs/installed/`，模拟结果位于 `results/`，运行日志位于 `logs/gachasimulate.log`（按体积轮转），窗口几何状态保存于 `window-state.json`，并通过单实例命名互斥锁/管道与 `<data_root>/configs/.store.lock` 防止多实例并发写入同一数据目录。结果展示字段与各图专属参数统一保存为 GSR 对应的独立 sidecar（`<stem>.visualize.json`），格式与保存规则见 [DisplayConfig](<docs/DISPLAY_CONFIG.md>)。

模拟表单的统计物品列表来自当前配置快照 `config.yaml` 的 `items`，默认优先选择 `draw_count`，否则选择第一项。

## 边界与不变量

- 桌面安装、本地选择与启动模拟均依据一次读取的完整内存快照校验，执行期间不按文件名重读 YAML；同 ID 的 `installed` 与 `local` 来源可独立共存和运行。
- [配置编译器](crates/gachasimulate-config/src/compiler.rs)将 [YAML 简写](docs/YAML_CONFIG_SYNTAX.md)直接展开为物品、池、规则、动作和条件节点。局部物品读取与完整编译共用声明顺序。批量校验只准备一次主配置，各终止文件独立校验保留量和合并后的原因集合。
- 引擎在终止配置、保留量和结果物品绑定后从只读 `CompiledProgram` 构建 `ExecutionPlan`。单次与批量模拟共用执行入口，批量计划由各线程共享。规则组与终止判断分别选择执行路径，调用环或分析超限时直接解释原程序。每线程的 `Scratch` 在每次 run 前重置，执行计划与内部状态不进入 GSR 或 IPC。
- [执行计划](crates/gachasimulate-engine/src/plan.rs)只按程序结构选择优化。只增库存的集齐检查、顺序换池和有序一次性奖励分别记录已确认的前缀。单池累加须证明每轮只有一个非计数物品增加，且不会溢出。条件树按原顺序短路，成功路径至多含一个动作段时可编译为跳转，判定完成后再执行动作。共享子树先核算展开规模，超限或需收集多个动作段时保留原树解释。
- [执行循环](crates/gachasimulate-engine/src/run.rs)按原树实际访问的条件节点和动作计步，省去的比较仍计入预算。只有无副作用的连续检查可合并计费，遇到取消检查点或步数上限时逐步计费。
- 每次模拟的随机流由全局种子和该次模拟的序号决定。改变线程数、分块大小或总次数，已有序号的结果保持一致。
- 前端不决定可执行文件路径或受信任输出目录；这些能力只存在于 Rust 宿主与 `src-tauri`，并通过最小权限 ACL 暴露固定业务命令。
- 前端运行时校验收敛在用户输入边界（模拟表单、分析图自定义步长、导出文件名/格式）、外部读取/保存 `DisplayConfig v3` 边界与 `BigInt` 精确解析处；同仓 Rust 返回的内部可信 IPC 响应与事件直接按契约消费。
- 选择结果（`select_gsr_result`）与“查看本次结果”（`open_simulation_result`）均支持传入可选 `default_theme`（仅当目标 GSR 缺少 sidecar 时生效，由当前工作台解析后的明暗主题初始化）；`select_gsr_result` 通过 `ResultSessionHost::default_picker_directory()` 打开系统文件选择器（有已载入结果且其所在目录仍存在时跟随该目录，否则默认打开 `<data_root>/results`）。宿主返回候选会话，前端完成 `BigInt` 曲线建模后调用 `confirm_result_session` 才正式切换会话；建模失败或确认过期时保留当前有效结果。当前查看的图表类型（`active_chart`，默认 `summary`）是前端会话内状态，不持久化；放弃草稿完全由前端本地重置状态；新模拟覆盖同名 GSR 时直接替换并删除旧 sidecar。
- 模拟任务由宿主按 `taskId` 与递增 `seq` 维护唯一状态；前端点击取消后立即冻结当前读数并屏蔽迟到进度，重连时以宿主快照对账，忽略旧任务或过期序号。worker 完成后宿主对临时 GSR 执行 O(1) 头部、尾部与文件大小复核再原子提交；取消、错误或写盘失败均清理本次临时文件，不破坏已提交产物，启动时顺带清扫残留 `.tmp-*.gsr`。
- 导出前，前端等待当前结果的保存队列完成，并同时冻结已保存的 `CurveViewModel` 快照与当前 `chart_type`，后续编辑、切图或切页/页面卸载均不改变已接受的导出任务。导出握手由 `select_export_destination` 一步完成（选择目录、检查同名覆盖并直接启动或请求覆盖确认）；写入 `.partial.<ext>` 后逐文件直接原子替换提交，部分成功时保留已提交文件，失败或取消时尽力删除残留临时文件而不阻塞关窗。
- 4K 视频导出使用 Windows WebView2 `ICoreWebView2SharedBuffer` 共享帧槽（严格 1 帧在途背压确认），Rust 零拷贝直写随包 `ffmpeg.exe`（`-f rawvideo -pixel_format rgba`）；静态图表（`summary`）与单选 PNG 导出仅使用 Tauri 原始二进制请求体，不分配 33 MiB 共享缓冲区。
- 窗口关闭与应用退出共用宿主 `shutdown()` 流程，在有限超时内取消并回收所有工作进程、FFmpeg 进程与共享缓冲区后直接允许退出；超时或残留临时文件清理失败仅记录日志，不阻塞用户关窗。
- `src/visualize/` 不依赖 Tauri、Node.js 或导出宿主；图表预览、结果可视化与 4K 素材导出共用同一套 `CurveViewModel`、分布派生模型、动画时间轴与 Canvas 2D 场景。

## 可视化与导出

```text
Analysis -------> validate_and_parse_analysis -> prepare_curve_data --+
                                                                      +-> apply_curve_display -> CurveViewModel
DisplayConfig v3 (外部加载/保存边界执行 validate_display_config) -----+    -> render_visualize_scene / render_chart_preview (summary / cdf / pmf / hazard)
                                                                           -> Tauri Interactive / Preview / 4K Export
```

- `apply_curve_display` 分离编辑态实时预览与保存持久化校验：编辑态与预览调参实时预览直接信任内部草稿结构（允许 `result_item_name` 暂为空字符串），仅在外部加载与保存提交边界执行完整的 `validate_display_config` 校验。
- `src/visualize/data/{distribution.ts, pmf.ts, hazard.ts}` 直接由 `PreparedCurveData` / `CurveViewModel` 单遍派生精确整数频次、`x_range` 截断范围、PMF 离散/等宽直方图与完整未截断分布精确离散度（`std_dev` / `cv`）以及 Hazard 条件达成率与 Wilson 95% 置信区间；`src/visualize/canvas/derivation_cache.ts` 按 `chart_points` 引用通过 `WeakMap` 缓存派生结果，避免动画逐帧重复建模。
- `src/visualize/canvas/` 维护一套支持浅色/深色双主题（`DisplayConfig.theme`）、固定 `3840 × 2160` 完整场景与 `2800 × 1400` 独立图表预览设计坐标的 Canvas 2D 渲染器，所有 2.5D 卡片、内凹槽道（`geometry_3d.ts`）与 2:1 等轴 3D 语义雕塑（`motif_3d.ts`）均采用平涂纯色/低透明填充（零渐变、零高斯模糊阴影），等待随包 `IBM Plex Sans SC` 与 `JetBrains Mono` 字体就绪后再测量字宽、省略号和标记标签边界。
- 高基数 CDF 阶梯折线在绘制阶段按 `0.5px` 像素列抽稀（合并同列连续单调阶梯点、保留进出 `y` 与起止锚点），同时保持 `P50 / P95` 分位揭示帧基于可视区间内的原始精确 `ExactCDFPoint` 计算。
- 编辑模式停在动画终态，画布隐藏可编辑文本并按当前图表输出设计坐标下的 `EditableFieldRectMap`（`summary` / `cdf` / `pmf` 包含 6 项，`hazard` 省略 `result_item_unit` 包含 5 项，底部说明映射至 `charts.<id>.note`），由 React 在对应缩放位置叠加原生单行 `<input>` 负责中文输入法与焦点管理，持久化由顶栏显式保存（`Ctrl+S`）、完成编辑或导出前保存队列触发。
- `summary` 为纯静态场景（`is_static_chart`），忽略 `elapsed_ms` 且仅支持单帧 4K PNG 导出。动态分析图（`cdf` / `pmf` / `hazard`）由 `resolve_export_frame_state` 统一驱动 `0–59` 整数帧语义，动画在第 `57` 帧（`ANIMATION_COMPLETION_FRAME`）到达终态，第 `57–59` 帧保持完全一致的终态画面；单格式 PNG 仅绘制第 57 帧，双格式导出复用同一次第 57 帧绘制同时输出 PNG 与视频帧。

## 契约索引

| 契约 | 用途与边界 | 版本与兼容性 | 定义权威 | 生产方 | 消费方 | 文档 |
| --- | --- | --- | --- | --- | --- | --- |
| YAML Config | 用户配置输入 | schema v3 | `gachasimulate-config` validator | 配置作者 | Rust Compiler / Config Store | [`YAML_CONFIG_SYNTAX.md`](docs/YAML_CONFIG_SYNTAX.md) |
| GSR | 持久化模拟结果 | 分块 v3；不读取旧格式 | `gachasimulate-engine` codec、`gachasimulate-types` 常量与固定 fixture | `gachasimulate-engine` / `worker` | `gachasimulate-engine` analyzer | [`GSR.md`](docs/GSR.md) |
| Analysis | analyzer 的 JSON 输出 | 严格拒绝未知字段 | JSON Schema 定义结构，Rust/TS 校验器定义跨字段不变量 | `gachasimulate-engine` analyzer | Tauri 工作台与 Canvas 导出 | [`ANALYSIS.md`](docs/ANALYSIS.md) |
| DisplayConfig | 独立可视化 sidecar（画布主题、共享文案与四图配置） | v3；不隐式兼容 v1、v2 或未知字段 | JSON Schema | Tauri 结果编辑、主题切换与参数调整 | Tauri 工作台与 Canvas 导出 | [`DISPLAY_CONFIG.md`](docs/DISPLAY_CONFIG.md) |
| Config Repository | 配置仓库 index、manifest 和包文件集合 | v1 | `gachasimulate-config` repository validator | 配置仓库 Rust 打包器 | `gachasimulate-config-store` | [`CONFIG_REPOSITORY.md`](docs/CONFIG_REPOSITORY.md) |
| Desktop / Export IPC | Tauri 命令、事件与 4K 帧传输 | 内部配套契约 | `gachasimulate-desktop-contract` 与共享 fixture | `src-tauri` / `gachasimulate-host` | `src/renderer/` | [`gachasimulate-desktop-contract`](crates/gachasimulate-desktop-contract/src/lib.rs)、[`tauri_desktop_contract.ts`](src/shared/tauri_desktop_contract.ts)、[`tauri_export_contract.ts`](src/shared/tauri_export_contract.ts) |

## 专项文档

工作台布局和交互见 [Workbench Design](docs/WORKBENCH_DESIGN.md)，图表和导出画面见 [Visualization Design](docs/VISUALIZATION_DESIGN.md)。开发环境和检查命令见 [Development Checks](docs/DEVELOPMENT_CHECKS.md)，FFmpeg 构建与发布见 [维护脚本](scripts/README.md)。
