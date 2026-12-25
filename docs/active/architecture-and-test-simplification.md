# 架构简化、缺陷修复与测试瘦身计划

状态：进行中（已结合第二视角核查完成修订，待分阶段实施）

本工作文档记录基于第一性原理审查、跨模型核查及最终决策确认的精简与修复范围。标记为「主动契约调整」的条目涉及修改现行常驻文档与行为测试，实施时需同步更新对应文档与测试。

## 已确认的架构边界与总原则

- **总原则（主动契约调整）**：作为个人单机桌面工具，主动放宽现行文档与测试中的重型本地并发/防篡改保护，核心落盘仅保留常规“写临时文件再原子替换”，并同步瘦身对应常驻文档与测试。
- **保留**：独立 `gachasimulate-worker` 子进程、`gachasimulate-cli` crate。
- **合并**：将仅直接依赖 `gachasimulate-types` 的 `gachasimulate-runtime` 与 `gachasimulate-gsr` 合并；保持 `gachasimulate-config` 与 `gachasimulate-types` 独立且**保持跨平台（含 Ubuntu）可编译**（相邻 `GachaSimulate-Configs` 仓库 CI 运行于 Ubuntu）。
- **收紧（主动契约调整）**：放弃早期 JS 迁移遗留的宽松语法与 URL 兼容（移除 `1.0` 作整数、布尔作键、`num-bigint` 及多层 `%25` 解码）。
- **移除**：无障碍隐藏摘要 DOM（`visualize-a11y-summary`）。

## 阶段一：高优先级运行缺陷修复

1. **修复编辑态清空统计物品名抛异常并消除重复校验**
   - 涉及：`src/renderer/tauri_result_session_controller.ts`、`src/visualize/data/curve_model.ts`、`src/visualize/data/validate_display_config.ts`、`src/renderer/desktop_client.ts`。
   - 将编辑态实时预览与保存持久化校验解耦：`apply_curve_display` 允许编辑态 `result_item_name` 暂为空，仅在保存入口校验并给出行内提示；消除保存链路中两次 `validateDisplayConfig`（含 16 MiB 字节检查）+ 一次 `validate_display_config` 的重复结构校验。
2. **修复 `CanvasSceneViewport` 动画重播与编辑态双倍重绘**
   - 涉及：`src/renderer/components/CanvasSceneViewport.tsx`、`src/visualize/canvas/scene.ts`。
   - 通过 `ref` 持有最新绘制回调，解除动画 RAF `useEffect` 对 `draw_frame` 的依赖（仅依赖 `[editing, replay_nonce]`），明确由单一 effect 独占编辑态终态绘制（保留 `prefers_reduced_motion`、字体就绪与退出编辑行为），并用字段比较替代 `JSON.stringify`。
   - `render_visualize_scene` 单帧仅计算一次 `compute_top_meta_layout`，导出路径跳过未消费的 `editable_rects`。

## 阶段二：宿主与配置存储层瘦身（含主动契约调整）

1. **简化 `ExportHost` 提交流程与清理状态机（主动契约调整）**
   - 涉及：`crates/gachasimulate-host/src/export/files.rs`、`crates/gachasimulate-host/src/export.rs`、`src-tauri/src/export_commands.rs`、`crates/gachasimulate-host/tests/export_host.rs`。
   - 收敛为常规原子替换：选择目录时确认覆盖 → 写 `.partial.<ext>` → 原子替换 → 失败或退出时尽力清理临时文件（失败仅提示残留文件名，不阻塞关窗）。
   - 移除 Win32 `FileIdentity` FFI 两次身份复核、`.backup`/`.rollback` 三阶段并发回滚机、`verify_png_chunks`（主动放弃对自家 WebView2 输出 PNG 的逐 chunk CRC/IDAT 二次自检）、`ExportFileOps` 注入缝隙、`CleanupBlocked` 阻塞退出链与 `retry_export_cleanup`/`exit_after_export_cleanup`。
   - 测试清理按职责筛选：仅删除 `export_host.rs` 中针对人工嵌套竞态与伪造时间戳的故障注入测试，保留编码器回收、取消、锁文件清理及双格式帧序等有效生命周期测试。
2. **合并 `prepare_export` 预留握手并精简导出控制器**
   - 涉及：`crates/gachasimulate-host/src/export.rs`、`src-tauri/src/export_commands.rs`、`crates/gachasimulate-desktop-contract/src/export.rs`、`src/renderer/tauri_export_workflow_controller.ts`、`src/renderer/ExportDialogs.tsx`。
   - 将 `prepare_export` 与 `select_export_destination` 合并为单一命令；移除成功路径连续入队的 3 条合成准备事件（`PreparationStatus` × 2、`PreparationReady`）及 `PreparationFailed`/`PreparationCancelled`，移除 `to_legacy_terminal`/`ExportDialogProgress` snake_case 适配层。
   - 精简 `TauriExportWorkflowController` 为“握手由 RPC 驱动、运行期由事件驱动”；移除 `early_events` 前需确保 `start_task` 与 `post_video_buffer` 之间的 `Started` 早到事件不会丢失或重复启动帧泵。
3. **简化模拟后 GSR 复核与分析后二次序列化（主动契约调整）**
   - 涉及：`crates/gachasimulate-host/src/simulation.rs`（`verify_output`）、`crates/gachasimulate-gsr/src/analyze.rs`、`crates/gachasimulate-types/src/analysis.rs`、`crates/gachasimulate-host/src/worker.rs`。
   - 保留 `gachasimulate-worker` 子进程，但将 `verify_output` 从单线程 O(N) 全量解包并重复逐条求和改为 O(1) 文件存在/大小/基础元数据检查（主动放弃对自家 worker 临时输出中间记录损坏的二次全扫描，后续分析读取仍会校验）。
   - `analyze.rs` 跳过对自构造结果的 `validate_semantics()`，提供单一序列化产出/计长入口以消除 `CompactJsonSize` + 实际输出的两次完整 JSON 遍历。
4. **瘦身 `gachasimulate-config-store`（主动契约调整）**
   - 涉及：`crates/gachasimulate-config-store/src/package.rs`、`storage.rs`、`download.rs`、`lib.rs`、`Cargo.toml` 及 `tests/support/`。
   - 移除祖先目录句柄锁定（`pin_directory_path`/`EntryStamp`/`checked_directory_path`）以及末级目录重解析点检查（同时解除对 Windows Junction 等重解析点目录的拒绝）。
   - 移除两阶段 WAL 事务日志（`.install.json`/`.uninstall.json`/`removed-receipt.json`/崩溃回滚状态机），改为临时目录写入校验后替换目录并原子写 `installed-meta/<id>.json` 凭据；保留核心 `.store.lock`（去掉重解析点校验）。
   - 移除 `httpdate` 依赖及有界 HTTP 429 自动重试逻辑，直接使用 `ureq` 超时与必要重定向校验并在限流时显式报错。
   - `install_or_update` 改为先内存解压并执行 `validate_config_files()` 通过后再落盘替换，消除 staging 先 `sync_all` 写盘再整目录读回的往返。
5. **简化 `ResultSessionHost` 与 `SimulationHost` 清理链路（主动契约调整）**
   - 将草稿放弃完全收回前端处理：删除 `discard_result_draft` 命令、ACL 注册及只写不读的 `ResultState.save_error`、`Session.display`（同步移除放弃草稿时的宿主会话校验与对应测试）。
   - 主动放宽本地文件防外部篡改契约：移除 `GsrIdentity` 字节采样、写前重读旧 sidecar 与 `ResultFiles` 弱引用版本表。
   - 关窗清理改为有限超时尽力回收工作进程/FFmpeg/共享缓冲后直接放行（启动时顺手清理 `results/` 下陈旧 `.tmp-*.gsr`），取消阻塞关窗与 `resume_after_shutdown_error` 状态回退，合并 `finish_shutdown` 重复超时分支。

## 阶段三：Rust 核心 Crate 整合与清理

1. **合并 `gachasimulate-runtime` 与 `gachasimulate-gsr`**
   - 将两者合并为单一引擎 crate（同步收敛割裂在 `types` 与 `gsr` 中的 GSR 常量，迁移 5 处测试及 `scripts/check_tauri_windows_package.ps1` 中硬编码的 `crates/gachasimulate-gsr/fixtures/` 路径）。
   - `ResultChunkWriter` 当前存在 `GsrFileWriter` 与 `host/src/worker.rs` 中 `SavingWriter`（负责 `SimulationStage::Saving` 通知与取消检查）两个生产实现，合并时保留该 trait 或以显式阶段/取消回调替代后再移除。
   - 保留 `gachasimulate-cli`，将其仅测试使用的 `sha256_hex`、`read_dist_index` 下沉至测试文件，并与 `config-store` 复用公共 ZIP 快照加载逻辑。
2. **清理编译→执行重复校验、JS 历史兼容与死代码**
   - 消除 `compiler.rs` → `scheduler.rs` 的生产态双重全量 `CompiledProgram::validate_invariants()`（同时收口 `CompiledProgram` 可变公开字段或对外部构造入口保留必要索引边界检查，避免 Release 下非法构造触发 panic）。
   - 主动收紧 JS 迁移兼容：移除 `num-bigint` 依赖、`deserialize_json_u8`/`deserialize_json_u32`、`is_js_whitespace`、YAML 整值浮点与布尔作键分支，以及 `repository.rs` 多层 `%25` 解码链表（将 `download_url` 收紧为安全相对路径字符集）。
   - 仅统一语义完全一致的跨 crate 校验（如 `is_identifier`、SHA-256），保留配置 ID 与 Windows 通用文件名的合理规则差异。
   - 清理死符号与过细配置：`pub mod rng` 改为私有 `mod rng`（保留模块本身）；移除 `ConfigPackageFile`/`ConfigPackageBytes::metadata`/`ConfigSnapshot::file`；从公开 `SimulationOptions` 与 worker IPC 移除全生产默认 `None` 的 `chunk_size`/`max_in_flight_chunks`（保留内部 `#[cfg(test)]` 调度测试入口）；清理桌面专用层（`host`/`src-tauri`）中未测试的非 Windows `#[cfg(not(windows))]` 分支。

## 阶段四：内部 IPC 契约与前端清理

1. **收敛内部可信 IPC 运行时校验与镜像测试（主动契约调整）**
   - 涉及：`crates/gachasimulate-desktop-contract/`、`src/shared/tauri_*_contract.ts`、`src/renderer/desktop_client.ts`、`src/visualize/data/analysis.ts`。
   - 前端仅在用户输入边界与必要 `BigInt` 解析处校验，移除对同仓 Rust 响应与事件的逐字段运行时校验及 `console.warn` 后丢弃分支；删除 `wire_parsed_handoff` WeakMap、8 个零生产调用的校验导出与 `ajv` 测试依赖（同步更新 `docs/ANALYSIS.md`）。
   - 在 `gachasimulate-types` 为 `ConfigSnapshot`/`ConfigItem`/`TerminationSource` 直接派生 serde（保持 `camelCase` 与 `deny_unknown_fields` 现有 wire 格式），删除 `ConfigSnapshotWire` 等 remote shim；契约边界矩阵测试收敛至 Rust 一处，TS 侧保留共享 fixture 往返冒烟。
2. **清理前端控制器、样式与死代码**
   - 将 `SimulationClientTracker` 内联至 `TauriSimulationController`，保留 `taskId`、序号基线、取消失败恢复与冻结读数语义。
   - 统一 `components.css` 中的 `.segmented-control`、搜索框与输入框样式（消除 `preview.css` 覆写冲突）；抽取共享 Canvas 缩放 Hook 供 `CanvasSceneViewport` 与 `CanvasChartPreview` 共用。
   - 移除 `visualize-a11y-summary` 及经核实无引用的 Props/幽灵类名/死常量；**保留 `src/visualize/styles/tokens.css`（`.visualize-scope` 与 `preview.css` 依赖）**，仅删除其中 3 个死变量（`--color-host-divider`、`--color-cdf-line`、`--visualize-font-content`），保留生产在用的 `replay_token` 与 `on_animating_change`。
3. **高基数 CDF 阶梯折线按像素列抽稀**
   - 涉及：`src/visualize/canvas/cdf_chart.ts`、`src/visualize/canvas/layout.ts`。
   - 保持分位揭示帧计算基于原始精确阶梯点，对绘制折线顶点按像素列（如 0.5px 栅格，2488px 绘图区上限约 9,954 顶点）合并连续单调阶梯的首/末 `y`，避免高基数分布下 60 帧动画与导出提交数十万亚像素 `lineTo`，并实测验证视觉与分位揭示一致性。

## 阶段五：维护脚本、测试套件与 CI 精简

1. **拆分 CI 包检查与精简安装版 UI 验收脚本**
   - 将 CI 所需的 `--package-only` 安装校验（保持现有尽力卸载清理）拆为独立轻量脚本解除运行期 Playwright 导入依赖（如需 CI 不再下载 Playwright，同步调整其在 `package.json` 中的依赖分组）。
   - 精简 `scripts/verify_tauri_installed_workbench.mjs`：移除外部 `ffmpeg.exe` 像素均值差比对、`inert` DOM 篡改、`partial-case` 竞态及外网强依赖，收敛为单次离线核心冒烟。
2. **优化 CI 流水线与清理冗余维护测试**
   - 在 `.github/workflows/ci.yml` 中按 `scripts/ffmpeg_windows_source_lock.json` 与构建脚本哈希共同缓存 FFmpeg 二进制及构建证据，消除无缓存重编、重复合规打包与空跑 0 测试的 `cargo test -p gachasimulate-tauri`。
   - 删除 `scripts/maintenance.test.ps1`、`scripts/build_ffmpeg_win.test.mjs`、`scripts/application_licenses.mjs` 中废弃的非 `--include-rust` CLI 分支与空 npm `reviewed_overrides`（保留 `rust_reviewed_overrides`）；简化安装校验中的许可证核对。
3. **清理残留夹具与慢测试**
   - 将 `benchmark/cases/`（含 `multi_path_termination`）与 `test-fixtures/configs/` 中独特的语法语义用例迁入 `gachasimulate-config/tests/` 后移除这两个目录。
   - 保留 `GACHASIMULATE_OFFICIAL_CONFIGS`（原始配置源码目录）与 `GACHASIMULATE_CONFIGS_DIST`（打包 dist）的不同输入语义并在 `DEVELOPMENT_CHECKS.md` 补全说明。
   - 将 `gsr` 早停小限额参数化测试移入 `src/` 内部 `#[cfg(test)]`（避免外部 `tests/` 无法调用 `pub(crate)`）并保留真实边界冒烟；删除 `types/src/tests.rs` 中仅测测试替身 `MemoryChunkWriter` 的低价值用例（保留 `CancelToken` 测试）；将 `tauri_export_workflow.test.ts` 的 `flush_microtasks(150)` 改为显式完成信号。

## 关联常驻文档（完成后同步）

- [ARCHITECTURE.md](../../ARCHITECTURE.md)
- [AGENTS.md](../../AGENTS.md)
- [DEVELOPMENT_CHECKS.md](../DEVELOPMENT_CHECKS.md)
- [CONFIG_REPOSITORY.md](../CONFIG_REPOSITORY.md)
- [YAML_CONFIG_SYNTAX.md](../YAML_CONFIG_SYNTAX.md)
- [ANALYSIS.md](../ANALYSIS.md)
- [DISPLAY_CONFIG.md](../DISPLAY_CONFIG.md)
- [GSR.md](../GSR.md)
- [WORKBENCH_DESIGN.md](../WORKBENCH_DESIGN.md)
- [VISUALIZATION_DESIGN.md](../VISUALIZATION_DESIGN.md)
- [scripts/README.md](../../scripts/README.md)
