# 架构简化、缺陷修复与测试瘦身开发计划

状态：已完成（阶段一至阶段五及常驻文档同步全部落地）

本文档面向新会话中的开发者与 Coding Agent，提供可直接执行的分阶段改造规格、已拍板的架构边界、精确文件与符号清单、防回归护栏及验证方式。

## 一、项目前提与已确认的架构边界

本项目为个人 Windows x64 桌面工具，无历史版本向后兼容需求。以下架构边界已最终确认，实施时直接遵循，无需再次询问：

1. **主动放宽重型本地并发与防篡改契约**：针对单机单用户场景，移除面向对抗性多进程竞态的重型保护（128-bit FileID 两次复核、三阶段 `.rollback` 恢复、阻塞关窗、配置仓库 WAL 与祖先符号链接锁、模拟后全量重读 GSR、保存前防外部篡改 sidecar、内部可信 IPC 全量运行时校验），仅保留常规“写临时文件再原子替换”，并同步更新受影响的常驻文档与测试。
2. **主动收紧历史 JS 迁移兼容**：移除 `num-bigint` 依赖、YAML/JSON 整值浮点（`1.0` 作整数/版本号）、YAML 布尔标量作键、`is_js_whitespace` 与仓库 URL 多层 `%25` 解码（现有 `GachaSimulate-Configs` 全部正式配置均未使用）。
3. **保留组件**：保留独立 `gachasimulate-worker` 子进程（维持大 GSR 峰值内存即时归还 OS 与崩溃隔离）；保留 `gachasimulate-cli` crate。
4. **Crate 整合与跨平台边界**：合并 `gachasimulate-runtime` 与 `gachasimulate-gsr` 为单一引擎 crate；保持 `gachasimulate-config` 与 `gachasimulate-types` 独立且**保持跨平台（含 Linux/Ubuntu）可编译**（外部仓库 `GachaSimulate-Configs` 的 CI 运行在 Ubuntu）；非 Windows 条件分支清理仅限于桌面专用层（`gachasimulate-host`、`src-tauri`）。
5. **前端明确范围**：移除无障碍隐藏摘要 DOM（`visualize-a11y-summary`）；高基数 CDF 折线纳入按像素列抽稀优化。

> 实施建议：按阶段一至阶段五顺序逐阶段提交，每个阶段完成后跑通对应验证命令再推进下一阶段；涉及契约变更时同步修订文末列出的常驻文档。

---

## 二、阶段一：高优先级运行缺陷修复

### 1.1 修复编辑态清空统计物品名抛未捕获异常，并消除保存链路重复校验

- **现状缺陷**：
  - `src/renderer/tauri_result_session_controller.ts` 的 `change_field` 修改 `session.draft` 后立即调用 `apply_curve_display`（`src/visualize/data/curve_model.ts`），后者无条件执行 `validate_display_config`（`src/visualize/data/validate_display_config.ts`）强制 `result_item_name.length >= 1`。用户在编辑态退格清空「统计物品名称」准备重填时会在 React `onChange` 中直接抛异常，`this.update()` 被跳过，内部草稿与 UI 撕裂。
  - 单次保存结果字段会在同一对象上连续执行 3 次校验：`src/renderer/desktop_client.ts`（`validateDisplayConfig`，含 16 MiB UTF-8 序列化检查）→ `tauri_result_session_controller.ts`（再次 `validateDisplayConfig`）→ `curve_model.ts`（`validate_display_config` 结构校验），而 Rust 端（`crates/gachasimulate-host/src/results.rs`）已做持久化校验。
- **实施方案**：
  - 分离“编辑态实时预览”与“保存持久化校验”：`apply_curve_display` 直接信任内部结构并允许编辑态 `result_item_name` 暂为空字符串；仅在提交保存入口校验非空与 16 MiB 限制并输出行内错误提示。
  - 移除 `tauri_result_session_controller.ts` 保存回调中与 `apply_curve_display` 中的重复校验；保留外部读取/导入边界的 `DisplayConfig` 合法性校验。
- **验收要点**：编辑态可将「统计物品名称」清空再重新输入而不抛异常；清空状态下失焦/保存能正常显示行内错误且不崩溃。

### 1.2 修复 `CanvasSceneViewport` 重播后缩放异常重启与编辑态双倍重绘

- **现状缺陷**：
  - `src/renderer/components/CanvasSceneViewport.tsx` 中动画 RAF `useEffect` 依赖了包含 `[data, editing, scale]` 的 `draw_frame` 与 `fonts_ready`。点击「重播动画」后 `replay_nonce >= 1`，守卫 `replay_nonce === 0 && elapsed_ref.current >= ANIMATION_TOTAL_MS` 恒假，此后每次拖动窗口尺寸都会从 0ms 重播整段动画；编辑态每次按键会触发两个 `useEffect` 连续两次全画布重绘，且每次都执行 `JSON.stringify(prev) === JSON.stringify(result.editable_rects)`。
  - `src/visualize/canvas/scene.ts` 中 `render_visualize_scene` 单帧内先后由 `compute_editable_field_rects` 和 `draw_top_bar` 各自调用一次 `compute_top_meta_layout`，且 60 帧导出路径（`src/renderer/tauri_export_runner.ts`）根本不消费 `editable_rects`。
- **实施方案**：
  - 在 `CanvasSceneViewport.tsx` 中通过 `ref` 持有最新绘制回调，使动画 RAF `useEffect` **仅依赖 `[editing, replay_nonce]`**；明确由单一 `useEffect` 独占编辑态终态绘制（保留 `prefers_reduced_motion`、字体就绪与退出编辑行为）；仅在 `editing` 为真时更新 `editable_rects`，并用字段逐项比较替代 `JSON.stringify`。
  - 在 `src/visualize/canvas/scene.ts` 中每帧仅计算一次 `compute_top_meta_layout` 并向下透传；导出调用路径传入选项跳过 `editable_rects` 构造。
- **验收要点**：点击重播并播完动画后调整窗口大小不重新播放；编辑态输入字符单次按键仅重绘一次。

---

## 三、阶段二：宿主与配置存储层瘦身

### 2.1 简化 `ExportHost` 提交流程与清理状态机（主动契约调整）

- **涉及文件**：
  - `crates/gachasimulate-host/src/export/files.rs`
  - `crates/gachasimulate-host/src/export.rs`
  - `crates/gachasimulate-host/src/lib.rs`
  - `src-tauri/src/export_commands.rs`
  - `crates/gachasimulate-desktop-contract/src/export.rs`
  - `crates/gachasimulate-host/tests/export_host.rs`
- **实施方案**：
  - 提交流程收敛为：选择目录时检查同名文件并询问覆盖 → 写 `.partial.<ext>` → 直接原子替换（`MoveFileExW(MOVEFILE_REPLACE_EXISTING)` 或简化版替换，不保留 `.backup`/`.rollback`）→ 失败/取消/退出时尽力删除 `.partial` 临时文件（若被占用仅记录/提示残留文件名，不阻塞关窗或锁死导出槽位）。
  - 移除：`FileIdentity` 128-bit Win32 FFI 两次复核、`Output::clean_backup` 与 `BackupAction::{Restore, RestoreDisplacedThirdParty, Remove}` 状态机、`verify_png_chunks`（主动放弃对自家 WebView2 输出 PNG 的逐 chunk CRC/IDAT 自检，仅保留轻量格式/尺寸校验）、生产公共 trait `ExportFileOps`、`ExportCleanupStatus::Blocked`/`ExportTaskStatus::CleanupBlocked`、`DesktopHost::allow_exit_from_cleanup_blocked`、以及 Tauri 命令 `retry_export_cleanup` 与 `exit_after_export_cleanup`。
- **护栏（不可误删）**：
  - `crates/gachasimulate-host/tests/export_host.rs` 后半段（约 669 行）不仅含人工嵌套竞态与伪造时间戳测试，还包含**编码器关闭回收、取消最终处理、临时文件锁定关闭、双格式视频帧序**等有效生命周期测试；仅删除嵌套竞态/FileID 故障注入测试，保留上述有效测试。

### 2.2 合并 `prepare_export` 预留握手并精简导出控制器

- **涉及文件**：
  - `crates/gachasimulate-host/src/export.rs`（`prepare_export`、`select_export_destination`）
  - `src-tauri/src/export_commands.rs`
  - `crates/gachasimulate-desktop-contract/src/export.rs`
  - `src/renderer/tauri_export_workflow_controller.ts`（当前约 953 行）
  - `src/renderer/ExportDialogs.tsx`
- **实施方案**：
  - 当前 `prepare_export` 不做任何异步快照构建（前端已在内存冻结 `CurveViewModel`），成功路径仅持锁连续入队 3 条合成事件（2 条 `PreparationStatus` + 1 条 `PreparationReady`），另有 `PreparationFailed`/`PreparationCancelled` 分支。将 `prepare_export` 与 `select_export_destination` 合并为单一命令，删除上述准备阶段事件与 `Reservation` 状态机。
  - 删除前端历史 snake_case 适配层 `to_legacy_terminal` 与 `ExportDialogProgress`，让 `ExportDialogs.tsx` 直接消费契约类型。
  - 将 `TauriExportWorkflowController` 收敛为“握手阶段由 RPC 返回值驱动，运行期进度与终态由事件流驱动”的单一事实来源。
- **护栏（必须保证）**：
  - `start_task()` 返回前仍可能向 `mpsc` 通道发送 `Started` 事件，且 `src-tauri/src/export_commands.rs` 还要等待 `post_video_buffer()`；移除 `early_events` 缓冲前，须明确新协议中 `Started` / 取消 / 共享缓冲就绪的时序归属，避免丢事件或重复启动帧泵。

### 2.3 简化模拟后 GSR 复核与分析后二次序列化（主动契约调整）

- **涉及文件**：
  - `crates/gachasimulate-host/src/simulation.rs`（`verify_output`）
  - `crates/gachasimulate-gsr/src/analyze.rs`
  - `crates/gachasimulate-types/src/analysis.rs`（`validate`、`validate_semantics`、`CompactJsonSize`）
  - `crates/gachasimulate-host/src/worker.rs`、`crates/gachasimulate-cli/src/main.rs`
- **实施方案**：
  - 保留 `gachasimulate-worker` 子进程，但将 `SimulationHost::verify_output` 从单线程 O(N) 打开 GSR 逐块反序列化并重复逐条求和（`GsrReader` 解码时本已累加，宿主又重复累加一遍）改为 O(1) 检查：校验临时文件为普通文件、文件字节数等于 `completion.file_size`、基础完成元数据合法及头部固定元数据匹配（主动放弃对中间记录损坏的二次全扫描，后续 `analyze_gsr_file` 读取时仍会流式校验）。
  - `analyze_gsr_file` 不再对刚由自身排序构造的 `Analysis` 运行 `validate_semantics()`；提供单一序列化产出/有界字节计长入口（例如直接输出有界 JSON 字节供 `worker`/`cli` 写出），消除 `CompactJsonSize` 遍历一遍 + `bounded_json`/`serde_json::to_string` 再遍历一遍的两次完整 JSON 序列化（保留 64 MiB 精确上限校验）。

### 2.4 瘦身 `gachasimulate-config-store`（主动契约调整）

- **涉及文件**：
  - `crates/gachasimulate-config-store/src/package.rs`
  - `crates/gachasimulate-config-store/src/storage.rs`
  - `crates/gachasimulate-config-store/src/download.rs`
  - `crates/gachasimulate-config-store/src/lib.rs`
  - `Cargo.toml`、`crates/gachasimulate-config-store/Cargo.toml`
  - `crates/gachasimulate-config-store/tests/support/`
- **实施方案**：
  - **目录读取**：移除 `pin_directory_path`（祖先目录句柄锁定）、`checked_directory_path`、`EntryStamp`、`is_link` 以及 `require_directory` 中的重解析点拒绝检查（同时解决 Windows Junction 等重解析点目录被拒问题）；改为有界普通目录读取（`fs::read_dir` 限制文件数 ≤ 64 + `File::open` + 单文件 ≤ 1 MiB）。
  - **存储事务**：移除两阶段 WAL 事务日志（`.install.json`、`.uninstall.json`、`removed-receipt.json`、`tx_id`、`.backup` 恢复与回滚状态机），改为临时目录写入 → 替换 `installed/<id>` → 原子写 `installed-meta/<id>.json` 凭据（`local-config.json` 等单文件直接同目录临时文件 + `rename`，不再建/删 `.staging/` 子目录）；启动时仅清理残留 `.staging/` 目录；**保留** `.store.lock` 核心 `try_lock()`（仅去掉其中的重解析点检查）。
  - **下载与解压数据流**：移除 `httpdate` 外部依赖及有界 HTTP 429 自动 `sleep` 重试状态机，直接使用 `ureq` 的 `https_only(true)` + `timeout_global` + 必要重定向检查，遇到 429 直接报错由用户重试；`install_or_update` 改为先将内存中的 ZIP 解压至内存 `Vec<ConfigPackageBytes>` 并执行 `validate_config_files()` 通过后再写入暂存目录并切换上线，消除先 `sync_all` 写盘再整目录读回的往返。
  - 清理配套的 `tests/support/{package_read.rs, storage_commit.rs}` 与冗余的 `download_http.rs` 429 模拟时钟测试。

### 2.5 简化 `ResultSessionHost` 与 `SimulationHost` 清理链路（主动契约调整）

- **涉及文件**：
  - `crates/gachasimulate-host/src/results.rs`、`files.rs`
  - `crates/gachasimulate-host/src/simulation.rs`、`lib.rs`
  - `src-tauri/src/lib.rs`、`src-tauri/build.rs`、`src-tauri/capabilities/default.json`
  - `crates/gachasimulate-desktop-contract/src/results.rs`、`state.rs`
  - `src/renderer/tauri_result_session_controller.ts`、`src/renderer/desktop_client.ts`
- **实施方案**：
  - 将“放弃编辑草稿”完全收回前端重置本地状态：删除 `ResultSessionHost::discard_result_draft`、`DiscardResultDraftRequest`、Tauri 命令/ACL 注册、前端 IPC 调用，以及只写不读的 `ResultState.save_error` 与 `Session.display`（同步清理 `host/tests/host.rs` 中针对过期会话放弃返回冲突的测试）。
  - 移除 `GsrIdentity` 字节采样、保存前重读旧 sidecar 校验（允许保存覆盖外部损坏的 sidecar）以及 `ResultFiles` 的 `HashMap<PathBuf, Weak<AtomicBool>>` 弱引用版本表；新模拟覆盖同名 GSR 时直接替换 GSR 并删除对应旧 sidecar。
  - 窗口关闭流程（`DesktopHost::shutdown` / `src-tauri` 关闭拦截）：保留有限超时（如 2–3 秒）取消并回收运行中的 worker、FFmpeg 与共享缓冲区，超时或临时文件清理失败仅记日志后直接允许关窗，不再阻塞用户退出，移除 `SHUTDOWN_ERROR_EVENT_NAME`、`resume_after_shutdown_error` 状态回退与 `cancel_retryable` 锁槽状态机；启动时顺手扫除 `results/` 下陈旧 `.tmp-*.gsr`；合并 `simulation.rs` 中 `finish_shutdown` 重复的超时分支。

---

## 四、阶段三：Rust 核心 Crate 整合与清理

### 3.1 合并 `gachasimulate-runtime` 与 `gachasimulate-gsr`，保留 `gachasimulate-config` 与 `gachasimulate-cli`

- **实施方案**：
  - 将 `crates/gachasimulate-runtime` 与 `crates/gachasimulate-gsr` 合并为单一引擎 crate（如 `gachasimulate-engine`），同步收敛割裂在 `gachasimulate-types/src/result.rs` 与 `gachasimulate-gsr/src/lib.rs` 中的 GSR 常量。
  - 保留 `gachasimulate-config` 与 `gachasimulate-types` 独立，并确保两者在 Linux/Ubuntu 下无条件可编译测试。
  - 保留 `gachasimulate-cli` crate，但将仅被 `tests/end_to_end.rs` 使用的 `sha256_hex`、`read_dist_index` 下沉至测试文件，并与 `config-store` 复用公共内存 ZIP 快照加载逻辑。
- **护栏（必须同步处理）**：
  - **5 处硬编码夹具路径需同步迁移**：`crates/gachasimulate-host/tests/host.rs`、`crates/gachasimulate-host/tests/export_host.rs`、`crates/gachasimulate-host/tests/fixtures/worker_double.rs`、`crates/gachasimulate-host/tests/desktop_host_e2e.rs`、`scripts/check_tauri_windows_package.ps1` 均直接引用 `crates/gachasimulate-gsr/fixtures/`，合并后必须同步路径并更新 `docs/DEVELOPMENT_CHECKS.md` 中的检查命令。
  - **`ResultChunkWriter` 有两个生产实现**：除 `GsrFileWriter` 外，`crates/gachasimulate-host/src/worker.rs` 的 `SavingWriter` 在 `finish()` 前承担 `SimulationStage::Saving` 通知与 `check_cancel()` 检查；合并时保留该 trait，或先改为显式保存阶段回调 + 取消检查后再移除 trait。

### 3.2 清理重复不变量校验、JS 历史兼容与死代码

- **实施方案**：
  - **编译→执行重复校验**：消除 `compiler.rs` → `scheduler.rs` 的双重全量 `CompiledProgram::validate_invariants()`；同时收口 `CompiledProgram` 的可变公开字段（或对外部直接构造入口保留轻量索引边界检查），避免 Release 下非法程序在 `run.rs` 数组索引处 panic。
  - **收紧 JS 迁移兼容（主动契约调整）**：
    - 移除 `Cargo.toml` / `gachasimulate-config/Cargo.toml` 的 `num-bigint` 依赖（`yaml.rs` 改用 `u128::from_str_radix` 或常规位宽整数）。
    - 删除 `gachasimulate-types/src/analysis.rs` 的 `deserialize_json_u8` 与 `config.rs` 的 `deserialize_json_u32`；精简 `repository.rs` 中 `read_repository_index` 绕过 `Deserialize` 手写 `serde_json::Value` 的重复解析。
    - 移除 `gachasimulate-config/src/source.rs` 的 `is_js_whitespace`（改用 `str::trim()`）、`yaml.rs` 中的整值浮点转整数与布尔标量作键分支，以及 `repository.rs` 的多层 `%25` 解码链表（将 `download_url` 收紧为不含 `%` 的安全相对路径字符集）。
  - **跨 crate 去重**：仅统一语义完全一致的规则（3 份 `is_identifier` 收口至 `gachasimulate-types`；2 份 SHA-256 校验收口至 `gachasimulate-config`）；保留配置 ID（允许连字符/数字开头）、YAML item ID、Windows 通用文件名（含 `conin$`/`conout$`/上标数字）各自的合理差异。
  - **死符号与非 Windows 分支清理**：
    - `gachasimulate-runtime/src/lib.rs`：`pub mod rng;` 改为私有 `mod rng;`（**仅改可见性，模块内的 `RunRng`/Xoshiro256++ 为生产核心，不可删除**）。
    - 删除 `ConfigPackageFile`、`ConfigPackageBytes::metadata`、`ConfigSnapshot::file`（核实 `GachaSimulate-Configs` 仅用 `ConfigPackageBytes`）。
    - 从公开 `SimulationOptions` 与 `WorkerSimulationOptions` IPC 中移除全生产硬编码为 `None` 的 `chunk_size`/`max_in_flight_chunks`（分块调度确定性单测迁至引擎内部 `#[cfg(test)]` 辅助入口）。
    - 清理仅桌面层（`gachasimulate-host/src/export/files.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/export_commands.rs`）中未测试的 `#[cfg(unix)]` / `#[cfg(not(windows))]` 分支。

---

## 五、阶段四：内部 IPC 契约与前端清理

### 4.1 收敛内部可信 IPC 运行时校验与双向镜像测试（主动契约调整）

- **涉及文件**：
  - `crates/gachasimulate-types/src/config.rs`、`crates/gachasimulate-desktop-contract/src/config.rs`
  - `src/shared/tauri_desktop_contract.ts`、`src/shared/tauri_export_contract.ts`
  - `src/renderer/desktop_client.ts`、`src/visualize/data/analysis.ts`
  - `package.json`、`src/visualize/test/analysis.test.ts`、`src/shared/tauri_*_contract.test.ts`
- **实施方案**：
  - 前端运行时校验仅保留在**用户输入边界**（模拟表单、导出文件名/格式）与**必要 `BigInt` 转换**（`prepare_curve_data` 中解析 u64 字符串）；移除 `desktop_client.ts` 对同仓 Rust 响应与事件的逐字段校验及 `console.warn` 后丢弃分支，移除 `src/visualize/data/analysis.ts` 中的模块级隐式 `wire_parsed_handoff` `WeakMap` 与 `register_wire_parsed_analysis`/`consume_wire_parsed_analysis`。
  - 删除以下 **8 个零生产调用的校验导出**：
    - `src/shared/tauri_export_contract.ts`：`validateRawRgbaFrame`、`validatePngDimensions`、`validateExportPreparationRequest`、`validateExportDestinationRequest`、`validateExportTaskRequest`、`validateExportCancelRequest`（同时取消仅文件内使用的 `validateExportArtifact`、`validateExportTaskProgress` 的 `export`）；
    - `src/shared/tauri_desktop_contract.ts`：`validateResultCandidateSession`（保留或精简生产使用的 `validateResultCandidateSessionWithParsed`）；
    - `src/visualize/data/analysis.ts`：`validate_analysis`。
  - 在 `gachasimulate-types/src/config.rs` 直接为 `ConfigSnapshot`/`ConfigItem`/`TerminationSource` 派生 `Serialize`/`Deserialize`（**必须保持 `camelCase` 与 `deny_unknown_fields` 现有 wire 格式**），删除 `desktop-contract/src/config.rs` 中约 75 行 `ConfigSnapshotWire` remote shim。
  - 删除 `devDependencies` 中仅被 `analysis.test.ts` 做 2 行静态夹具正向校验的 `ajv`（同步更新 `docs/ANALYSIS.md`）；将契约边界矩阵测试收敛在 Rust `desktop-contract/tests/contract.rs` 一处，TS 侧保留共享 fixture 往返解析冒烟。

### 4.2 清理前端控制器、样式与死代码

- **控制器合并**：将 `src/shared/tauri_desktop_contract.ts` 中仅被 `TauriSimulationController` 单处实例化的 `SimulationClientTracker` 内联至 `src/renderer/tauri_simulation_controller.ts`，消除双份 `cancelPending` 维护，同时保留 `taskId`、序号基线、取消失败恢复与冻结读数语义。
- **样式与视口去重**：
  - 统一 `src/renderer/styles/components.css` 中的 `.segmented-control`、搜索框、输入框样式，删除 `preview.css`（`.segmented-control` 覆写冲突）、`repository.css`（`.repository-source-switch`/`.repository-search`）、`simulation.css`（`.item-search`）、`export.css`（`.export-name-input`）中的重复定义，合并后目视核对 4 页面明暗主题。
  - 抽取共享 Hook（如 `useFittedCanvasScale`）供 `CanvasSceneViewport.tsx` 与 `CanvasChartPreview.tsx` 共用容器缩放、字体等待与 DPR 同步逻辑。
- **明确待删死代码与无障碍摘要**：
  - 移除 `CanvasSceneViewport.tsx` 中的隐藏无障碍摘要 DOM（`visualize-a11y-summary`）及零引用属性 `data-load-state`、`data-render-mode`、`CanvasSceneControls`/`render_controls`。
  - 移除零生产引用的 Props 与符号：`Panel.tsx` 的 `kicker`、`PageHeader.tsx` 的 `eyebrow`、`TauriChartPreviewPage.tsx` 的 `on_return`（及 `preview.css` 对应死样式）、`tauri_result_session_controller.ts` 的 `discard_failed_draft`、`tauri_export_runner.ts` 中只写不读的 `active.promise` 与未用 `dispose()`、`src/shared/tauri_desktop_contract.ts` 的 `displayConfigForMissingSidecar`、幽灵类名（`page-heading--with-action`、`canvas-edit-field`/`--dirty`、`canvas-edit-overlay` 类名本身、`result-load-page`、`repository-toolbar--*`）、重复常量（`EXPORT_FRAME_COUNT`/`EXPORT_WIDTH/HEIGHT/FPS` 统一单一定义）、`src/renderer/styles/tokens.css` 中零引用变量（`--workbench-surface-elevated`、`--workbench-link`、`--workbench-mark-size`、`--workbench-card-stripe-inset`）。
- **护栏（不可误删）**：
  - **保留 `src/visualize/styles/tokens.css` 文件**（`src/renderer/tauri_main.tsx` 直接导入以提供 `.visualize-scope` 暗色控件方案，且 `preview.css` 消费其变量），仅删除其中 3 个死变量：`--color-host-divider`、`--color-cdf-line`、`--visualize-font-content`。
  - **保留**生产在用的 `replay_token`、`on_animating_change`、`data-animation-state`、`data-saved-formats`、`data-failed-formats` 及 `canvas-edit-overlay` 对应的布局 DOM 结构本身。

### 4.3 高基数 CDF 阶梯折线按像素列抽稀

- **涉及文件**：`src/visualize/canvas/cdf_chart.ts`、`src/visualize/canvas/layout.ts`。
- **实施方案**：
  - 分位揭示帧计算（`layout.ts` 的 `quantile_reveal_frames_curve`）继续基于原始 `ExactCDFPoint` 精确阶梯点，避免抽稀偏移分位跨越位置。
  - 在 `build_staircase_vertices` 中对同一像素列（按 0.5px 栅格量化；2488px 绘图区上限约 9,954 个顶点）内的连续单调阶梯点合并，仅保留进入该列的首 `y` 与离开该列的末 `y`。
- **验收要点**：补充高基数（如 5 万+ 去重值）测试验证顶点数有界、单调阶梯曼哈顿总长一致、无 NaN 且 4K 画面与分位揭示同步。

---

## 六、阶段五：维护脚本、测试套件与 CI 精简

### 5.1 拆分 CI 包检查与精简本地安装版验收脚本

- 将 `.github/workflows/ci.yml` 的 `--package-only` 安装校验（静默安装 → `scripts/check_tauri_windows_package.ps1` → 包内 worker 校验 → 现有尽力卸载清理）拆为独立轻量脚本，解除运行期对 `playwright` 的静态 import；如需 CI 完全不下载 Playwright，同步将其移出默认 `devDependencies` 或改为按需安装。
- 精简 `scripts/verify_tauri_installed_workbench.mjs`：移除 `resolveExternalFfmpeg` / `comparePngAndMp4TerminalFrames` 像素均值差比对、`unmount-export`（篡改移除 `inert`）、`partial-case` 时序竞态及外网拉取 GitHub 强依赖，收敛为单次冷启动的离线核心冒烟（加载本地配置 → 模拟 → 编辑保存 → 1 次 4K 导出 + `ffprobe` 元数据校验 → `WM_CLOSE` 退出）。

### 5.2 优化 CI 流水线与清理低收益维护测试

- 在 `.github/workflows/ci.yml` 中按 `scripts/ffmpeg_windows_source_lock.json` 与 `scripts/build_ffmpeg_win.ps1` 等脚本哈希**同时缓存 FFmpeg 二进制与构建证据**（保证合规包哈希绑定完整），消除每次 PR 无缓存从零编译 FFmpeg、重复合规打包/多轮整树 SHA-256 及对 0 测试的 `gachasimulate-tauri` 空跑 `cargo test`。
- 删除 `scripts/maintenance.test.ps1`（AST 抠函数 + `Invoke-Expression` 测 13 行 `setup_ffmpeg_win.ps1`）及 `package.json` 的 `test:maintenance`；删除 `scripts/build_ffmpeg_win.test.mjs`；删除 `scripts/build_ffmpeg_win.ps1` 同卷 `Move-Item` 后的重复 `Assert-IsolatedExecution`。
- 清理 `scripts/application_licenses.mjs` 废弃的非 `--include-rust` CLI 分支、空 npm `reviewed_overrides` 与非 Windows 分支（**保留** `application_licenses_policy.json` 中的 `rust_reviewed_overrides`）；将 `check_tauri_windows_package.ps1` 中的许可证逐字节重算简化为核对预期许可证文件存在且非空。

### 5.3 清理残留夹具与慢测试

- 将 `benchmark/cases/`（特别保留 `multi_path_termination` 验证）与 `test-fixtures/configs/` 中独特的 YAML 语法语义用例迁入 `gachasimulate-config/tests/` 后，移除这两个无生产消费的目录。
- **不要混用两个官方配置环境变量**：`GACHASIMULATE_OFFICIAL_CONFIGS`（`gachasimulate-config/tests/api.rs`，读展开的原始源码目录）与 `GACHASIMULATE_CONFIGS_DIST`（`cli`/`config-store`/`host`，读打包后的 `dist/index.json` + ZIP）对应不同输入结构，在 `docs/DEVELOPMENT_CHECKS.md` 中补全两者说明即可。
- 将 `gsr` 64 MiB 早停逻辑的小限额参数化测试移入引擎 crate `src/` 内部 `#[cfg(test)]`（外部 `tests/` 集成测试无法访问 `pub(crate)`），避免 Debug 单测构造数百万条记录，同时保留轻量上限边界测试；删除 `types/src/tests.rs` 中仅测试测试替身 `MemoryChunkWriter` 的用例（**保留 `CancelToken` 跨线程共享测试**）；将 `src/renderer/tauri_export_workflow.test.ts` 中固定轮次的 `flush_microtasks(40/150)` 替换为显式 Promise 完成信号。

---

## 七、验证方式与常驻文档同步

每完成一个阶段，按影响范围执行以下验证：

```powershell
# Rust 编译、测试与静态检查
cargo test --workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings

# 前端类型、单测与构建
pnpm test
pnpm build
```

全部阶段完成或涉及对应模块变更时，同步更新以下常驻文档（勿遗漏契约变化）：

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

## 八、完成记录

| 阶段 | 提交 | 摘要 |
| --- | --- | --- |
| 阶段一 | `bbb910f` | 修复编辑态清空统计物品名崩溃并消除保存链路重复校验；修复 `CanvasSceneViewport` 重播后缩放异常重启、编辑态双倍重绘及单帧重复计算页头布局。 |
| 阶段二 | `779d9e3` | 简化 `ExportHost` 直接原子提交与清理、合并单步导出目录握手、O(1) 模拟结果复核与单次 Analysis 序列化、瘦身 `gachasimulate-config-store`、前端本地放弃编辑草稿及非阻塞有限超时关窗。 |
| 阶段三 | `2a64201` | 合并 `gachasimulate-runtime` 与 `gachasimulate-gsr` 为 `gachasimulate-engine`，保持 `gachasimulate-config` 与 `gachasimulate-types` 跨平台可编译，清理重复校验、JS 历史兼容与死代码。 |
| 阶段四 | `7bb1193` | 收敛内部 IPC 校验、移除 `ajv` 与隐藏无障碍摘要 DOM、抽离 `useFittedCanvasScale`、统一工作台样式并实现高基数 CDF 0.5px 像素列抽稀。 |
| 阶段五 | `72c9c94` | 拆分无 Playwright 的包校验脚本、精简离线单次冷启动 UI 冒烟、CI 双缓存 FFmpeg 二进制与构建证据、清理低收益维护测试与残留夹具。 |
| 常驻文档同步 | 本次变更 | 同步更新上述全部常驻文档及本计划状态，并通过 `pnpm run test:markdown:links` 校验。 |
