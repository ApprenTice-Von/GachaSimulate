# 架构简化、缺陷修复与测试瘦身计划

状态：进行中（待分阶段实施）

本工作文档记录基于第一性原理代码审查确认的精简与修复范围、架构边界决策及验收要求。完成后同步相关常驻文档并按需归档。

## 已确认的架构边界

- **保留**独立 `gachasimulate-worker` 子进程（维持大 GSR 内存即时归还 OS 与崩溃隔离）。
- **合并**零第三方依赖的 `gachasimulate-runtime` 与 `gachasimulate-gsr` crate，保留 `gachasimulate-config` 独立以供外部 `GachaSimulate-Configs` 仓库依赖。
- **保留** `gachasimulate-cli` crate 作为独立命令行入口，仅清理其中重复与仅测试公开的接口。
- **移除**无障碍隐藏摘要 DOM（`visualize-a11y-summary`）。

## 阶段一：高优先级运行缺陷修复

1. **修复编辑态清空统计物品名抛异常并消除 3 重重复校验**
   - 涉及：`src/renderer/tauri_result_session_controller.ts`、`src/visualize/data/curve_model.ts`、`src/visualize/data/validate_display_config.ts`、`src/renderer/desktop_client.ts`。
   - 将编辑态实时预览与保存持久化校验解耦：`apply_curve_display` 允许编辑态 `result_item_name` 暂为空，仅在保存入口校验并给出行内提示；移除保存链路上的重复 `DisplayConfig` 校验。
2. **修复 `CanvasSceneViewport` 动画重播与编辑态双倍重绘**
   - 涉及：`src/renderer/components/CanvasSceneViewport.tsx`、`src/visualize/canvas/scene.ts`。
   - 通过 `ref` 持有最新绘制回调，使 RAF 动画 `useEffect` 仅依赖 `[editing, replay_nonce]`，避免重播后缩放窗口异常重启；静态重绘仅在 `!is_animating` 时触发，并用字段比较替代 `JSON.stringify`。
   - `render_visualize_scene` 单帧仅计算一次 `compute_top_meta_layout`，并在导出路径跳过未消费的 `editable_rects`。

## 阶段二：宿主与配置存储层瘦身

1. **简化 `ExportHost` 提交流程与清理状态机**
   - 涉及：`crates/gachasimulate-host/src/export/files.rs`、`crates/gachasimulate-host/src/export.rs`、`src-tauri/src/export_commands.rs`、`crates/gachasimulate-host/tests/export_host.rs`。
   - 收敛为：选择目录时确认覆盖 → 写 `.partial.<ext>` → 原子替换 → 失败或退出时尽力清理临时文件（失败仅提示残留文件名，不阻塞退出）。
   - 移除 128-bit Win32 `FileIdentity` FFI、`.backup`/`.rollback` 三阶段并发回滚机、`verify_png_chunks`、`ExportFileOps` 注入缝隙、`CleanupBlocked` 阻塞退出链、`retry_export_cleanup`/`exit_after_export_cleanup` 及配套 ~680 行人工嵌套竞态测试。
2. **合并 `prepare_export` 伪异步预留握手并精简导出控制器**
   - 涉及：`crates/gachasimulate-host/src/export.rs`、`src-tauri/src/export_commands.rs`、`crates/gachasimulate-desktop-contract/src/export.rs`、`src/renderer/tauri_export_workflow_controller.ts`、`src/renderer/ExportDialogs.tsx`。
   - 将 `prepare_export` 与 `select_export_destination` 合并为单一命令；移除同步连发的 4 种 `Preparation*` 事件、前端 `early_events` 缓冲与 `to_legacy_terminal`/`ExportDialogProgress` snake_case 适配层，确立“握手由 RPC 驱动、运行期由事件驱动”的单一事实来源。
3. **移除模拟后全量重读 GSR 与分析后二次序列化**
   - 涉及：`crates/gachasimulate-host/src/simulation.rs`（`verify_output`）、`crates/gachasimulate-gsr/src/analyze.rs`、`crates/gachasimulate-types/src/analysis.rs`、`crates/gachasimulate-host/src/worker.rs`。
   - 在保留 `gachasimulate-worker` 子进程前提下，将 `verify_output` 从单线程 O(N) 全量解包求和改为 O(1) 文件存在/大小/头尾校验；`analyze.rs` 移除对自构造结果的 `validate_semantics()` 并提供单一序列化产出/计长入口以消除二次全量 JSON 序列化。
4. **瘦身 `gachasimulate-config-store`**
   - 涉及：`crates/gachasimulate-config-store/src/package.rs`、`storage.rs`、`download.rs`、`lib.rs`、`Cargo.toml` 及 `tests/support/`。
   - 移除祖先目录句柄锁定（`pin_directory_path`/`EntryStamp`/`checked_directory_path`，同时解除对 Windows Junction/OneDrive/Scoop 符号链接目录的误拒）。
   - 移除两阶段 WAL 事务日志（`.install.json`/`.uninstall.json`/`removed-receipt.json`/回滚状态机），改为临时目录写入校验后替换；保留核心 `.store.lock`（去掉重解析点校验）。
   - 移除 `httpdate` 依赖及 HTTP 429 后台 sleep 重试状态机，直接依赖 `ureq` 超时配置并显式报错。
   - `install_or_update` 改为先在内存中解压并编译校验，通过后再落盘替换，消除“先 `sync_all` 写盘再整目录读回”的往返。
5. **清理 `ResultSessionHost` 与 `SimulationHost` 冗余链路**
   - 删除全链路空转命令 `discard_result_draft` 及只写不读字段 `ResultState.save_error`、`Session.display`。
   - 移除 `GsrIdentity` 字节采样、写前重读旧 sidecar 与 `ResultFiles` 弱引用版本表。
   - 关窗清理改为有限超时尽力回收子进程/临时文件后直接放行（启动时顺手清理 `results/` 下陈旧 `.tmp-*.gsr`），消除阻塞关窗与 `resume_after_shutdown_error` 状态回退，合并 `finish_shutdown` 重复超时分支。

## 阶段三：Rust 核心 Crate 整合与清理

1. **合并 `gachasimulate-runtime` 与 `gachasimulate-gsr`**
   - 将两者合并为单一无外部依赖引擎 crate（同步收敛割裂在 `types` 与 `gsr` 中的 GSR 常量，评估简化单一实现 `ResultChunkWriter` trait）；保持 `gachasimulate-config` 独立不引入无关依赖。
   - 保留 `gachasimulate-cli`，但将仅用于测试的 `sha256_hex`、`read_dist_index` 下沉至测试文件，并与 `config-store` 复用公共 ZIP 快照加载逻辑。
2. **清理编译→执行重复校验、JS 历史兼容与死代码**
   - 将 `CompiledProgram::validate_invariants()` 从生产路径双重调用降级为 `#[cfg(debug_assertions)]` 或轻量边界检查。
   - 移除 JS 迁移残留：`num-bigint` 依赖、`deserialize_json_u8`/`deserialize_json_u32`、`is_js_whitespace`、YAML 浮点作整数/布尔作键分支、80,000 层 `%25` 链表解码（`download_url` 直接限定安全相对路径字符集）。
   - 跨 crate 统一 `is_identifier`、安全 ID/Windows 保留设备名及 SHA-256 校验；清理 `ConfigPackageFile`、`ConfigSnapshot::file`、空 `pub mod rng`、全生产硬编码 `None` 的 `chunk_size`/`max_in_flight_chunks` 以及未测试的非 Windows `#[cfg(not(windows))]` 分支。

## 阶段四：内部 IPC 契约与前端清理

1. **收敛内部可信 IPC 运行时校验与双向镜像测试**
   - 涉及：`crates/gachasimulate-desktop-contract/`、`src/shared/tauri_*_contract.ts`、`src/renderer/desktop_client.ts`、`src/visualize/data/analysis.ts`。
   - 前端仅在用户输入边界与必要 `BigInt` 转换处校验，移除对同仓 Rust 响应与事件的逐字段运行时校验及静默丢弃分支；删除 `wire_parsed_handoff` WeakMap、8 个零生产调用的校验导出与 `ajv` 依赖。
   - 在 `gachasimulate-types` 为 `ConfigSnapshot`/`ConfigItem`/`TerminationSource` 直接派生 serde，删除 `ConfigSnapshotWire` 等 remote shim；契约边界矩阵测试收敛至 Rust 一处。
2. **清理前端控制器、样式与死代码**
   - 将 `SimulationClientTracker` 内联至 `TauriSimulationController`，消除双份 `cancelPending` 状态。
   - 统一 `components.css` 中的 `.segmented-control`、搜索框与输入框样式（消除 `preview.css` 覆写冲突）；抽取共享 Canvas 缩放 Hook 供 `CanvasSceneViewport` 与 `CanvasChartPreview` 共用。
   - 移除 `visualize-a11y-summary` 及所有零引用 Props、幽灵类名、死 CSS 变量、`src/visualize/styles/tokens.css` 冗余文件与重复常量。

3. **高基数 CDF 阶梯折线按像素列抽稀**
   - 涉及：`src/visualize/canvas/cdf_chart.ts`。
   - 在 `build_staircase_vertices` 中对落在同一像素列（如 0.5px 栅格）内的连续单调阶梯点合并，仅保留进入该列的首 `y` 与离开该列的末 `y`，在 4K 画面视觉等价的前提下将顶点数封顶在数千以内，避免统计大跨度积分/货币类物品时 60 帧动画与导出提交数十万次亚像素 `lineTo`；同步核验 `stroke_partial_polyline` 与分位揭示帧同步精度。

## 阶段五：维护脚本、测试套件与 CI 精简

1. **拆分 CI 包检查与精简安装版 UI 验收脚本**
   - 将 CI 所需的 `--package-only` 安装/卸载校验拆为独立轻量脚本，解除 CI 对 `playwright` 的绑定。
   - 精简 `scripts/verify_tauri_installed_workbench.mjs`：移除外部 `ffmpeg.exe` 像素均值差比对、`inert` DOM 篡改、`partial-case` 竞态及外网强依赖，收敛为单次离线核心冒烟。
2. **优化 CI 流水线与清理冗余维护测试**
   - 在 `.github/workflows/ci.yml` 中按 `scripts/ffmpeg_windows_source_lock.json` 与构建脚本哈希缓存 FFmpeg 构建产物，消除无缓存重编、重复合规打包/多轮 SHA-256 校验与空跑 0 测试的 `cargo test -p gachasimulate-tauri`。
   - 删除 `scripts/maintenance.test.ps1`、`scripts/build_ffmpeg_win.test.mjs`、`scripts/application_licenses.mjs` 的非 `--include-rust` 与空 `reviewed_overrides` 死分支；简化包内许可证检查。
3. **清理残留夹具与慢测试**
   - 清理无生产消费方的 `benchmark/cases/` 与 `test-fixtures/configs/`（补充少量独特语法组合进 `gachasimulate-config/tests/`），统一官方配置环境变量为 `GACHASIMULATE_CONFIGS_DIST`。
   - 为 `gsr` 早停提供 `pub(crate)` 参数化限额入口替代 Debug 600 万条记录/64 MiB 慢单测；删除 `types/src/tests.rs` 测标准库/Mock 的用例；将 `tauri_export_workflow.test.ts` 的 `flush_microtasks(150)` 改为显式完成信号。

## 关联常驻文档（完成后同步）

- [ARCHITECTURE.md](../../ARCHITECTURE.md)
- [AGENTS.md](../../AGENTS.md)
- [DEVELOPMENT_CHECKS.md](../DEVELOPMENT_CHECKS.md)
- [CONFIG_REPOSITORY.md](../CONFIG_REPOSITORY.md)
- [YAML_CONFIG_SYNTAX.md](../YAML_CONFIG_SYNTAX.md)
- [scripts/README.md](../../scripts/README.md)
