# scripts：项目维护脚本

本目录存放项目构建、质量检查、许可证处理和发布相关的维护脚本。

## 文件职责

### 维护脚本测试

| 文件 | 职责 |
| --- | --- |
| [markdown_links.test.mjs](markdown_links.test.mjs) | 校验仓库内已跟踪 Markdown 文件的本地链接全部指向已跟踪文件；通过 `pnpm run test:markdown:links` 执行。 |
| [tauri_renderer_dev.test.mjs](tauri_renderer_dev.test.mjs) | 通过 Vite 中间件模式验证 Tauri 开发入口页能够解析并加载渲染进程入口模块；通过 `pnpm run test:tauri:renderer:dev` 执行。 |

### Windows 应用打包

| 文件                                                         | 职责                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| [application_licenses.mjs](application_licenses.mjs)         | 从实际 npm 生产依赖与 Rust 运行时 crate（通过 `cargo metadata --locked --filter-platform x86_64-pc-windows-msvc` 盘点 Tauri 主程序与 worker）生成确定性的应用许可证材料，按版本化策略拒绝未复核许可证、缺失正文和版本失配。 |
| [application_licenses.test.mjs](application_licenses.test.mjs) | 使用固定 fixture 验证 npm 与 Rust 许可证生成、排序、拒绝路径和版本覆盖，并检查当前真实生产依赖树。 |
| [application_licenses_policy.json](application_licenses_policy.json) | 应用许可证生成器允许的 npm/Rust 表达式、精确版本人工覆盖和静态材料映射。 |
| [stage_tauri_worker.ps1](stage_tauri_worker.ps1)             | 构建并将 `gachasimulate-worker` 暂存为 Tauri `externalBin` 所需的 Windows target-triple 侧车文件名。 |
| [check_tauri_windows_package.ps1](check_tauri_windows_package.ps1) | 校验安装目录中的主程序、worker、FFmpeg 和预期许可证文件（存在且非空）。在隔离 `PATH` 下核对 FFmpeg 版本及随包 worker 的大整数分析。 |
| [verify_tauri_windows_package.mjs](verify_tauri_windows_package.mjs) | 独立无 Playwright 依赖的安装包校验脚本（由 `pnpm run test:package:tauri:win` 执行）：确认当前用户无已有 HKCU 安装后静默安装一次，调用 `check_tauri_windows_package.ps1` 检查包内资源，完成后尽力卸载清理。 |
| [test_tauri_installed_ui.ps1](test_tauri_installed_ui.ps1) | 在独立 Windows 桌面上运行安装版 UI 验收，保留真实 WebView2 和原生对话框。 |
| [verify_tauri_installed_workbench.mjs](verify_tauri_installed_workbench.mjs) | 复用 `verify_tauri_windows_package.mjs` 完成安装与包内资源校验后，通过 Playwright CDP 执行单次冷启动的离线核心冒烟验收（本地配置模拟 → 原位编辑与 sidecar 保存 → 单次 4K PNG/MP4 导出与随仓 `ffprobe` 元数据校验 → `WM_CLOSE` 正常退出；不依赖外网访问 GitHub 或外部 `ffmpeg.exe`），完成后卸载清理。 |

完整 UI 验收可在本地 Windows 桌面按需运行。它使用独立的 WebView2 数据目录，CDP 连接失败时报告应用进程状态及错误详情。

应用许可证的生成与策略校验共用 `application_licenses.mjs` 的材料准备逻辑。`node scripts/application_licenses.mjs --verify <目录>` 按策略及当前实际 npm/Rust 生产依赖重新计算期望材料，核对完整文件集合和内容，不修改目标目录；安装目录检查脚本 `check_tauri_windows_package.ps1` 仅核对策略声明的预期许可证文件全部存在且非空。

#### 发布流程

确定新版本后，在仓库根目录运行 `pnpm run version:sync 0.5.0`（将示例版本换成目标版本，不带 `v`）。[版本同步脚本](sync_version.mjs) 仅更新 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `Cargo.lock` 中的桌面应用版本。检查差异后将四个文件一起提交。脚本不会创建提交或标签。

`pnpm run version:check` 以 `package.json` 为准只读检查四处版本，CI 与本地打包都会执行。发布前可用 `pnpm run version:check v0.5.0` 额外核对拟推送的标签。

Windows 安装包包含 Tauri 桌面程序、`gachasimulate-worker` 和从固定源码构建的 FFmpeg。[CI](<../.github/workflows/ci.yml>) 的 `ffmpeg-windows` job 按源码锁、构建脚本与许可证文件哈希同时缓存 `build/ffmpeg/win32-x64/bin` 与 `build/ffmpeg/win32-x64/materials`（确保命中缓存时仍保留完整构建证据与合规包哈希绑定）；后续 `tauri-package-windows` 构建 NSIS 安装包并运行 `pnpm run test:package:tauri:win`，在 `main` 分支验收通过后生成与安装包哈希绑定的 FFmpeg 合规包，将安装包、合规包及校验文件上传为 `windows-release-assets`。

[Release workflow](<../.github/workflows/release.yml>) 由 `v*` tag 触发，通过同一脚本检查 tag 和应用版本，并验证该提交最近一次 push CI 已成功。它下载已有产物，创建 draft Release，上传完成后公开发布，不重新构建或重复检查；标签必须指向仍保有发布产物的成功 `main` CI 提交。

### FFmpeg 处理

| 文件                                                         | 职责                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| [acquire_ffmpeg_sources.ps1](acquire_ffmpeg_sources.ps1)     | 在线下载 FFmpeg/zlib 归档并校验哈希，克隆 x264 并切换到固定提交。已有归档和工作树只校验，不自动更新或重置。 |
| [build_ffmpeg_win.ps1](build_ffmpeg_win.ps1)                 | 唯一对外构建入口。检查 Windows x64 和源码身份，记录完整 MSYS2 包快照，调用内部 Bash 构建，检查产物集合、PE 导入和隔离 PATH 运行，再替换安装目录；失败保护旧产物。 |
| [build_ffmpeg_win_ucrt64.sh](build_ffmpeg_win_ucrt64.sh)     | 内部编译实现，由 PowerShell 传入环境和路径。构建三个组件，收集源码、许可证、参数、日志、链接映射和能力清单，不直接供日常调用。 |
| [package_ffmpeg_compliance.ps1](package_ffmpeg_compliance.ps1) | 校验材料与二进制的对应关系，生成版本化 ZIP、清单和校验文件；可记录本次安装包哈希。 |
| [setup_ffmpeg_win.ps1](setup_ffmpeg_win.ps1)                 | 面向开发者的一键式下载和构建脚本，用于便捷构建 ffmpeg。      |
| [package_ffmpeg_compliance.test.ps1](package_ffmpeg_compliance.test.ps1) | 使用已有构建的独立副本验证材料打包、错误输入拒绝、旧包保护和安装包哈希关联。 |
| [ffmpeg_windows_source_lock.json](ffmpeg_windows_source_lock.json) | 自编译源码版本、归档名、哈希和 x264 提交的唯一配置来源。     |
| [ffmpeg_compliance_README.md](ffmpeg_compliance_README.md)   | 随合规包分发的英文说明模板，包含解包后的离线源码恢复和重建步骤。它面向材料接收者，保持自包含，不依赖仓库文档链接。 |

#### 环境与运行顺序

从仓库根目录使用 Windows 原生 PowerShell 7 和 Node/pnpm。MSYS2 默认为 `C:\msys64`，工具链采用滚动版本，不在项目内锁定；版本记录用于追溯，不保证以后重建相同二进制。维护者或 CI 在构建前从 UCRT64 shell 准备环境：

```bash
pacman -S --needed bash tar xz make git diffutils \
  mingw-w64-ucrt-x86_64-gcc \
  mingw-w64-ucrt-x86_64-binutils \
  mingw-w64-ucrt-x86_64-pkgconf \
  mingw-w64-ucrt-x86_64-nasm
```

所需 CRT、头文件和运行库由包依赖提供；以上包名仅用于环境准备，不约束传递依赖的拆包结构。构建按工具能力检查：编译、链接和检查工具必须来自 `/ucrt64/bin`，Bash/MSYS 辅助工具可来自 `/usr/bin`，`gcc -dumpmachine` 必须严格等于 `x86_64-w64-mingw32`。实际构建、链接映射、PE 导入和隔离 PATH 运行检查共同验证工具链可用性。MSYS2 包数据库仅用于记录完整环境快照。构建脚本不安装或升级环境，也不依赖 MSYS2 的 zlib/x264 包。

```powershell
# 在线准备；默认保存到 tmp/ffmpeg-build-inputs
pwsh -NoProfile -File scripts/acquire_ffmpeg_sources.ps1

# 使用固定的本地输入，构建阶段不访问网络
$lock = Get-Content scripts/ffmpeg_windows_source_lock.json -Raw | ConvertFrom-Json
pnpm run build:ffmpeg:win -- `
  -X264Source tmp/ffmpeg-build-inputs/x264 `
  -FfmpegArchive "tmp/ffmpeg-build-inputs/$($lock.ffmpeg.archive_name)" `
  -ZlibArchive "tmp/ffmpeg-build-inputs/$($lock.zlib.archive_name)"

pnpm run package:ffmpeg:compliance
pnpm run test:ffmpeg:compliance
```

源码准备支持 `-OutputDirectory` 和 `-MsysRoot`；构建支持 `-MsysRoot`、三个源码路径和 `-Jobs`（默认逻辑处理器数）。源码也可手动放到本地，但必须匹配源码锁；x264 必须是固定提交的干净 Git 工作树，并保留 `origin/master` 引用，供版本生成和离线 bundle 归档使用。

材料打包支持 `-BuildRoot`（默认 `build/ffmpeg/win32-x64`）、`-OutputDirectory`（默认 `dist`）和可选的 `-Installer <安装包路径>`。记录安装包哈希只表示关联，不自动证明安装包包含该 FFmpeg。

#### 编译与产物检查

zlib 从官方归档构建静态库并运行上游检查；x264 构建静态 8-bit 库，关闭 CLI、OpenCL 和共享库。两者只安装到本次临时私有前缀，不写入 MSYS2。FFmpeg 的 pkg-config 搜索限制到该前缀，链接映射确认使用私有 zlib，并拒绝系统 zlib/x264 静态库。

FFmpeg 从 `--disable-everything --disable-autodetect` 开始裁剪，启用 `rawvideo` 输入、libx264 编码、MP4 封装及回归探测所需组件，使用 `--enable-gpl`，不启用 nonfree。精确参数以 Bash 实现和本次材料为准。configure 会自动带入依赖，例如 MOV/MP4 所需的 AC3 parser 和 ffmpeg 所需的基础过滤器；这些组件不代表启用了音频编码或网络。

成功产物安装到 `build/ffmpeg/win32-x64`。在同卷 staging 目录完成能力检查后，PowerShell 验证 `bin/` 只有 `ffmpeg.exe`、`ffprobe.exe`，PE 导入只含允许的 Windows 系统 DLL，并复制到临时目录、清空开发工具 PATH 后运行。通过后再替换安装目录；替换失败时恢复旧产物。整个目录被 Git 忽略。

#### 材料收集与打包

每次构建的 `materials/` 保存：

- **源码与重建输入**：原始 FFmpeg/zlib 归档、包含版本历史的 `x264.bundle`、源码锁与哈希、补丁清单、构建脚本副本及其 `GPL-3.0-or-later` 许可证、离线重建说明。
- **环境与构建记录**：完整 MSYS2 包快照、实际工具版本与 GCC 目标架构、路径、三套 configure 参数、完整构建与 configure 日志。
- **产物证据**：版本/buildconf、能力清单、二进制 SHA-256、`*-link.map` 中的静态库成员和启动对象，以及 `*-pe-imports.txt` 中的 DLL 依赖。FFmpeg 没有 `-parsers` 命令行选项，parser 清单从本次生成注册表提取，并保留原始 `parser_list.c`。
- **许可证**：仅收集 FFmpeg、x264、zlib 三个组件的许可证；构建脚本另附其项目许可证。不归档编译器源码或 MSYS2 构建配方。

打包流程检查：

- 三个软件的源码、核心许可证、哈希或链接记录，若缺失则停止打包。
- 校验归档和 bundle 的构建时哈希、二进制与构建记录一致，并拒绝不符合预期的 GPL/libx264 配置或 `--enable-nonfree`。

输出为 `GachaSimulate-vX.Y.Z-windows-x64-ffmpeg-compliance.zip` 及 `.zip.sha256`，版本来自根目录 `package.json`。ZIP 包含完整材料、关联应用版本/提交/二进制哈希的 `manifest.json` 和内部 `SHA256SUMS`。重建说明模板在打包时更新；二进制构建脚本保留构建时副本。

材料打包测试会在 `tmp/ffmpeg-verification/package-check-*/` 保留独立副本和检查结果，覆盖源码/bundle 或二进制被修改、必要材料缺失、nonfree 配置以及失败时旧 ZIP 保留。
