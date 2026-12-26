# AGENTS.md

## 文档入口

- 面向用户的项目用途、亮点与快速启动：[README](<README.md>)。
- 项目代码地图、模块边界和稳定不变量：[Architecture](<ARCHITECTURE.md>)。
- YAML 配置语法与执行顺序：[YAML Config Syntax](<docs/YAML_CONFIG_SYNTAX.md>)。
- 配置仓库 index、manifest 与包协议：[Config Repository](<docs/CONFIG_REPOSITORY.md>)。
- 持久化结果与分析输出格式：[GSR](<docs/GSR.md>)、[Analysis JSON](<docs/ANALYSIS.md>)。
- 独立展示配置与保存契约：[DisplayConfig](<docs/DISPLAY_CONFIG.md>)。
- UI 设计原则与交互不变量：[Workbench Design](<docs/WORKBENCH_DESIGN.md>)、[Visualization Design](<docs/VISUALIZATION_DESIGN.md>)。
- 开发与提交前按影响范围执行检查：[Development Checks](<docs/DEVELOPMENT_CHECKS.md>)。
- FFmpeg 源码准备、构建脚本职责与材料收集等项目维护脚本：[scripts README](<scripts/README.md>)。
- 以上是日常开发入口。`docs/archived/` 保存已结束的实验、旧契约与审查记录，追溯相关决策时可查阅。

## 开发环境与启动入口

- 仓库唯一维护的开发、构建和检查基准是 Windows x64。Node/pnpm 与 Rust（MSVC stable）在 Windows 原生环境运行；随包 FFmpeg 从固定源码在 MSYS2 UCRT64 环境中构建。
- 不要复用 WSL/Linux 的 `node_modules` 或构建产物。
- 首次准备环境：`pnpm install --frozen-lockfile`，确保 `cargo` 与 `rustc` 可用；如需打包或验证真实 MP4 导出，按 `scripts/README.md` 准备固定源码构建的 FFmpeg。
- 启动 Tauri 桌面应用：`pnpm run dev`（自动构建 `gachasimulate-worker` 侧车并启动 Tauri dev 壳）。
- 构建并验收 NSIS 安装包：`pnpm run package:tauri:win`、`pnpm run test:package:tauri:win` 及 `pnpm run test:installed:ui`。
- 完整环境说明和检查矩阵见 Development Checks。

除上述默认入口外，不要在本文件复制链接文档中的详细命令、配置语法或实现清单。文档与实现冲突时，以源码和行为测试为准，并修正对应文档。

## 修改边界

- 修改 YAML 语法或配置合法性时，按 `docs/YAML_CONFIG_SYNTAX.md` 同步检查 `crates/gachasimulate-config` 与相关测试，并保持 `crates/gachasimulate-config` 与 `crates/gachasimulate-types` 跨平台可编译。
- 修改配置仓库 index、manifest 或包文件集合时，按 `docs/CONFIG_REPOSITORY.md` 检查 `crates/gachasimulate-config`、`crates/gachasimulate-config-store` 及相关测试。
- 修改单次模拟语义、GSR 编解码或 Analysis 分析实现时，先对齐 `docs/YAML_CONFIG_SYNTAX.md` 中的执行顺序及 `docs/GSR.md`、`docs/ANALYSIS.md` 契约，再检查 `crates/gachasimulate-engine` 和行为测试。
- 修改 CLI、worker 或保存结果时，确认启动请求选择 `result_item`、分块 GSR、Analysis 和独立 DisplayConfig `*.visualize.json` sidecar 契约，并验证 Tauri 展示与 Canvas 导出仍能消费 `Analysis + DisplayConfig`。
- 修改 Tauri 命令、事件、配置扫描、模拟任务或导出生命周期时，保持 `ARCHITECTURE.md` 中的宿主与前端信任边界，并同步更新 `crates/gachasimulate-desktop-contract`、`src/shared/tauri_*_contract.ts` 与相关测试。
- 修改 UI 视觉、布局或交互时，遵循 `docs/WORKBENCH_DESIGN.md` 与 `docs/VISUALIZATION_DESIGN.md` 的设计原则与交互不变量；修改 CDF、marker、统计展示、动画或 Canvas 导出时，同时保持 `ARCHITECTURE.md` 中的共享 Canvas 2D 与导出边界。
- 修改可视化输入时，按 `docs/ANALYSIS.md` 与 `docs/DISPLAY_CONFIG.md` 同步检查 Schema、校验、类型和相关测试。

## 容易忽略的行为

- 跨进程整数统计（`runs`、`total_result`、分布值与统计量）在 Analysis JSON 中使用规范无符号十进制字符串，前端以 `BigInt` 保持精确读数，避免超过 `Number.MAX_SAFE_INTEGER` 时发生舍入。
- 对于不承诺长期存在或不承诺迁移的数据结构，不使用 `schema_version` 或者 `version` 等版本字段，例如 [Analysis JSON](<docs/ANALYSIS.md>)。

## 提交信息

Commit message 遵循 [Conventional Commits](<https://www.conventionalcommits.org/en/v1.0.0/>)：

```text
<type>(<scope>): <简短描述>

[可选的详细说明]
```
