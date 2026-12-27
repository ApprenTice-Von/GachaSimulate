# Development Checks

本文面向 Agent 和贡献者，集中维护环境准备、检查命令与按改动范围选择验证的方法。所有 PowerShell 命令从仓库根目录使用 Windows x64 原生 PowerShell 7 执行；逐项确认退出码，失败后先修复再继续。

## 前置准备

Node.js 24、pnpm 11.3.0 与 Rust stable（`rustc` / `cargo` / `rustfmt` / `clippy`，MSVC target `x86_64-pc-windows-msvc`）均使用 Windows 原生安装。不要复用 WSL/Linux 的 `node_modules` 或构建产物。

```powershell
# 安装锁定依赖
pnpm install --frozen-lockfile

# 启动 Tauri 桌面应用（自动构建并暂存 gachasimulate-worker）
pnpm run dev
```

Windows NSIS 打包与真实 MP4 导出验证另需按 [scripts README](<../scripts/README.md#环境与运行顺序>) 在 MSYS2 UCRT64 中准备固定源码构建的 FFmpeg 及合规材料。

## 标准检查命令

### Rust 工作区

`gachasimulate-tauri` 编译期需要嵌入 `dist/tauri-renderer`，因此运行全工作区 `cargo clippy --workspace --all-targets -- -D warnings` 或 `cargo test --workspace` 前须先执行 `pnpm run build:tauri:renderer`。在尚未构建前端产物时（与 CI 的 `rust-windows` job 一致），可先用 `--exclude gachasimulate-tauri` 检查核心与宿主 crate。离线 Rust 端到端集成测试（`ConfigStore` + `DesktopHost` + `gachasimulate-worker`）位于 `crates/gachasimulate-host/tests/desktop_host_e2e.rs`，随 `cargo test -p gachasimulate-host` 或 `cargo test --workspace` 直接运行。

```powershell
# Rust 格式、静态检查与全工作区测试（需先构建 dist/tauri-renderer）
pnpm run build:tauri:renderer
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# 仅检查核心与宿主 crate（不依赖 dist/tauri-renderer，同 CI 前置步骤）
cargo clippy --workspace --exclude gachasimulate-tauri --all-targets -- -D warnings
cargo test --workspace --exclude gachasimulate-tauri

# 检查跨平台配置 crate（不启用可选 zip 特性，对应 Ubuntu/Linux CI 编译边界）
cargo test -p gachasimulate-config --no-default-features

# 可选：校验官方源码的包文件集合、主配置和各终止文件
$env:GACHASIMULATE_OFFICIAL_CONFIGS = (Resolve-Path ../GachaSimulate-Configs/configs).Path
cargo test -p gachasimulate-config -- --ignored
# 可选：本地单线程 release 差分与测速，另计四线程模拟、写入和分析总耗时
cargo test --release -p gachasimulate-engine --lib benchmark_plans -- --ignored --nocapture
Remove-Item Env:GACHASIMULATE_OFFICIAL_CONFIGS -ErrorAction SilentlyContinue

# 可选：从官方 dist（index.json 与 ZIP）验证安装、编译、模拟和分析
$env:GACHASIMULATE_CONFIGS_DIST = (Resolve-Path ../GachaSimulate-Configs/dist).Path
cargo test -p gachasimulate-config-store -p gachasimulate-cli -- --ignored
cargo test -p gachasimulate-host --test desktop_host_e2e
Remove-Item Env:GACHASIMULATE_CONFIGS_DIST -ErrorAction SilentlyContinue
```

跨仓库检查假定两个仓库位于同一父目录。`desktop_host_e2e` 是普通测试，设置 `GACHASIMULATE_CONFIGS_DIST` 后使用指定的打包产物，未设置时使用测试生成的离线包。

`benchmark_plans` 按 manifest 遍历场景，复用每线程库存与缓冲。各路径行依次输出通用耗时（ms）、所测路径耗时（ms）和加速比。每组预热后交替测七批，分别求耗时中位数和两者之比，三组结果逐列取中位数。另输出平均计划构建耗时（μs）、四线程端到端耗时（ms）、单批逻辑步数和两条路径的实际条件比较次数。测速需要本地配置源码，耗时不作为 CI 门槛。

### 前端、契约与仓库质量

本地需先安装 `actionlint`；CI 使用 workflow 声明的固定版本，并将 workflow 检查作为其它 job 的前置条件。

```powershell
# GitHub Actions workflow 与仓库内 Markdown 链接
actionlint
pnpm run test:markdown:links

# 第三方许可证（npm + Rust 运行时 crate）、格式、静态规则与类型
pnpm run test:application-licenses
pnpm run format:check
pnpm run lint
pnpm run typecheck

# 可视化输入契约、BigInt 曲线模型与共享 Canvas 2D 场景
pnpm run test:visualize

# Tauri 桌面命令/导出契约、工作台控制器与独立导出帧泵
pnpm run test:desktop

# Tauri 前端开发入口与生产构建
pnpm run test:tauri:renderer:dev
pnpm run build:tauri:renderer
```

### Windows NSIS 打包与真实安装版验收

打包前须完成固定 FFmpeg 构建及材料检查。发布流程统一见 [scripts README](<../scripts/README.md#发布流程>)。

CI 必须通过 `test:package:tauri:win`。需要验收真实界面或 4K 导出时，在本地 Windows 桌面运行 `test:installed:ui`。

```powershell
# 准备 npm + Rust 许可证材料、暂存 worker 并生成 Tauri NSIS 安装包
pnpm run package:tauri:win

# 静默安装并检查主程序、worker、FFmpeg 和许可证（独立无 Playwright 依赖的 scripts/verify_tauri_windows_package.mjs）
pnpm run test:package:tauri:win

# 在独立 Windows 桌面执行离线单次冷启动核心 UI 冒烟验收
# （包含包内资源检查、本地配置模拟、原位编辑保存、单次 4K PNG/MP4 导出与
#   随仓 ffprobe 元数据校验及 WM_CLOSE 正常退出；不依赖 GitHub 外网或外部 ffmpeg.exe，
#   但当前用户不得存在已安装的 HKCU 实例）
pnpm run test:installed:ui

# 仅在格式检查失败时执行，再重新运行 format:check
pnpm run format
```

需要在当前桌面观察安装版 UI 时，运行 `pwsh -NoProfile -File scripts/test_tauri_installed_ui.ps1 -ShowWindows`。

## 按影响范围选择

- YAML 语法、配置编译或配置仓库协议：`cargo fmt`、`cargo clippy`、`cargo test -p gachasimulate-config --no-default-features`、`cargo test -p gachasimulate-config -p gachasimulate-config-store`。
- 模拟引擎（运行时、分块 GSR 与 Analysis 生成）：`cargo fmt`、`cargo clippy`、`cargo test -p gachasimulate-engine -p gachasimulate-cli`。
- Tauri 桌面命令、工作进程、结果会话、导出宿主或 WebView2 SharedBuffer：`cargo fmt`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`pnpm run test:desktop`、`pnpm run typecheck`。
- [Analysis](<ANALYSIS.md>) 或 [DisplayConfig](<DISPLAY_CONFIG.md>) 输入契约：同步核对 Schema、semantic validator、Rust/TS 类型和 fixture，执行 `pnpm run test:visualize`、`pnpm run test:desktop`、`cargo test --workspace` 与 `pnpm run typecheck`。
- Canvas 2D 画面、CDF、marker、统计展示、动画或导出帧泵：`pnpm run test:visualize`、`pnpm run test:desktop`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run build:tauri:renderer`，并在安装版验收中检查真实 PNG/MP4 成品。
- npm 生产依赖、字体或 Rust 运行时 crate：`pnpm run test:application-licenses`、`pnpm run package:tauri:win`、`pnpm run test:package:tauri:win`。
- 工程维护脚本：按改动脚本执行 `pnpm run test:application-licenses`、`pnpm run test:markdown:links` 或 `pnpm run test:tauri:renderer:dev`；FFmpeg 构建另按 [scripts README](../scripts/README.md) 执行源码、构建和材料检查。
- 文档：核对命令与实现状态，执行 `pnpm run test:markdown:links`。
