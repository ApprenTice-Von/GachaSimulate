# Electron / Tauri 可视化导出性能基线

> 本报告于 2026-11-29 整理归档，记录 Windows x64 同一开发机上，可视化与导出链路从旧 **Electron + Recharts/DOM + 隐藏窗口 CDP 截图 + FFmpeg PNG 管道** 迁移至新 **Tauri v2 + 共享 Canvas 2D + WebView2 `ICoreWebView2SharedBuffer` + FFmpeg `rawvideo` RGBA** 后的实测耗时、峰值工作集内存、传输路线对照与口径边界。

## 结论

- **正式 4K（3840×2160、60 FPS、60 帧、H.264/`yuv420p`）空闲导出耗时（1 次预热 + 5 次正式运行中位数）**：
  - **旧 Electron 阶段 D（生产构建、CDP `Page.captureScreenshot` + FFmpeg 9.0.1 PNG 管道）**：`11,748.5 ms`（约 `11.75 s`；Phase 0 FFmpeg 8.0.1 早期对照为 `16,800 ms`）。
  - **新 Tauri `v0.4.0` 正式 Canvas 2D（MP4 单格式）**：**`3,668.7 ms`**（范围 `3,484.7–3,973.7 ms`），较旧 Electron 阶段 D 提速 **`3.20×`**（耗时下降 **`68.8%`**）。
  - **新 Tauri `v0.4.0` 正式 Canvas 2D（MP4 + PNG 双格式，复用同一次第 57 帧绘制）**：**`3,773.9 ms`**（范围 `3,601.8–3,932.0 ms`），较 MP4 单格式仅增加 `105.2 ms`（`+2.9%`），较旧 Electron 阶段 D 仍提速 **`3.11×`**（耗时下降 **`67.9%`**）。
  - **新 Tauri `v0.4.0` 正式 Canvas 2D（PNG 单格式，第 57 帧）**：**`240.7 ms`**（范围 `196.7–275.8 ms`），走 Raw IPC 且不分配 33 MiB 共享缓冲区、不启动 FFmpeg。
- **阶段 3A 跨进程传输路线对照（同一 3840×2160 × 60 帧 = `1.85 GiB` 轻量探针画布）**：
  - **Tauri `InvokeBody::Raw`（`http://ipc.localhost`）**：总耗时 `105,562.7 ms`（纯 IPC 估算占 `103,341.9 ms`，吞吐仅约 `18 MiB/s`）。
  - **Windows WebView2 `ICoreWebView2SharedBuffer`**：总耗时 **`2,516.5 ms`**（纯 IPC 控制信令仅 `339.9 ms`），提速 **`41.9×`**，产物（`68,841 B`）逐字节一致，且零新增第三方 crate、无需放宽 CSP。
- **进程树峰值内存（Windows Working Set）**：
  - 新 Tauri `v0.4.0` 正式 MP4 / 双格式导出期间，应用进程树（Rust 宿主 + WebView2 子进程树）峰值工作集中位数为 **`922.8–952.6 MiB`**（最大 `965.6 MiB`，其中 Rust 宿主仅 `147.6–151.8 MiB`），较旧 Electron Phase 0 观测的 Electron 进程树独立峰值（约 `2.95 GiB` / `3,021 MiB`）下降约 **`68%`**；FFmpeg 编码进程峰值工作集中位数为 `2,981.9–3,445.7 MiB`（最大 `3,470.6 MiB`，旧 Electron Phase 0 观测约 `4.00 GiB`）。
- **分发与前端依赖体积变化**：
  - 退场旧 Electron、C++、TS 编译器与 Recharts/D3 后，Tauri NSIS 安装包体积约 `42.68 MiB`（含三档思源黑体 OTF 约 `50 MB` 原始字体与随包 FFmpeg/ffprobe），npm 生产依赖由 `55` 个精简至 `10` 个，渲染端生产 JS 产物约 `325 kB`（gzip 约 `101 kB`）。

## 测量环境与版本

全部测量均在同一台 Windows x64 主机上完成：

| 项目 | 旧 Electron 基线（已归档） | 新 Tauri + Canvas 2D（阶段 3A / `v0.4.0`） |
| --- | --- | --- |
| 硬件平台 | 13th Gen Intel Core i9-13900HX（24 cores / 32 logical CPUs）、63.7 GiB RAM | 同左 |
| OS | Windows 11 `10.0.26200`（x64） | Windows 11 `10.0.26300`（x64） |
| 桌面壳与渲染内核 | Electron `43.3.0` / Chromium `150.0.7871.212` | Tauri v2 / Edge WebView2 `158.0.4370.45` |
| 导出渲染与传输 | 隐藏 `ExportHost` DOM/Recharts 窗口 + CDP `Page.captureScreenshot`（PNG 帧管道） | 应用级离屏 Canvas 2D + `getImageData` + WebView2 `ICoreWebView2SharedBuffer`（RGBA 管道；单帧 PNG 走 Raw IPC） |
| 测量提交与日期 | Phase 0（2026-08-27）；Stage D `7946aeb` / `6377117`（2026-09-10） | 3A 传输实验（2026-11-28）；`v0.4.0` 正式场景 `748a5e5`（2026-11-29） |
| 随包 FFmpeg | FFmpeg `9.0.1`（PNG 输入；SHA-256 `efcef8a7...f5556a`） | FFmpeg `9.0.1`（启用 `rawvideo` RGBA 输入；SHA-256 `305e1c17...393e8b3`） |
| 随包 `ffprobe` | `c8c73758...96f11f59` | `cba7ae84...24bd3b7c` |
| `gachasimulate.exe` SHA-256 | — | `39abd09022ee67a3463e52fdb5ef7ea7062bdd342c40e54f4520937a67bf7ec1` |

> 完整旧 Electron 实验记录见 [Electron 导出实验归档](ELECTRON_EXPORT_EXPERIMENTS.md)；本次 `v0.4.0` 随包 `ffmpeg.exe` 与 `ffprobe.exe` 完整 SHA-256 分别为 `305e1c17a17defd02eff59c2a54b807830e32bf170191fe3d2f549008393e8b3` 与 `cba7ae841df45817cf629529bcaed44d27776502d1c724d0724bd3b7caa47029`。

## 一、正式生产导出对照（Electron vs Tauri `v0.4.0`）

### 汇总对比（空闲场景，3840×2160、60 FPS、60 帧）

| 路线与场景 | 格式 | 重复口径 | 耗时中位数 ms | 耗时范围 ms | 应用树峰值工作集 MiB | FFmpeg 峰值工作集 MiB | 相对 Electron 阶段 D |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Electron Phase 0（CDP + FFmpeg 8.0.1，2026-08-27） | MP4 | 正式 5 次 | 16,800.0 | 16,690–17,360 | ~3,021（~2.95 GiB） | ~4,096（~4.00 GiB） | 0.70× |
| Electron 阶段 D（生产构建 + FFmpeg 9.0.1，2026-09-10） | MP4（空闲） | 1 预热 + 5 正式 | 11,748.5 | 未留存范围 | 未分项留存 | 未分项留存 | 1.00×（基线） |
| **Tauri `v0.4.0` 正式 Canvas 2D（2026-11-29）** | **MP4 单格式** | **1 预热 + 5 正式** | **3,668.7** | **3,484.7–3,973.7** | **922.8（最大 965.6）** | **2,981.9（最大 3,460.2）** | **3.20×（-68.8%）** |
| **Tauri `v0.4.0` 正式 Canvas 2D（2026-11-29）** | **MP4 + PNG 双格式** | **1 预热 + 5 正式** | **3,773.9** | **3,601.8–3,932.0** | **952.6（最大 956.9）** | **3,445.7（最大 3,470.6）** | **3.11×（-67.9%）** |
| **Tauri `v0.4.0` 正式 Canvas 2D（2026-11-29）** | **PNG 单格式** | **1 预热 + 5 正式** | **240.7** | **196.7–275.8** | **756.4（最大 770.6）** | **0.0（不启动）** | — |

> 注：旧 Electron 阶段 D 另测得“模拟并发中位数 `19,360.8 ms`”与“分析并发中位数 `12,269.3 ms`”；本轮 `v0.4.0` 仅测空闲导出场景，未复测并发模拟/分析叠加载荷。

### Tauri `v0.4.0` 正式 Canvas 2D 逐次原始数据

测试使用 `benchmark/cases/weighted_pool` 执行 `100,000 runs` 得到的真实多点 CDF 结果，并填写完整中文展示字段（标题 `加权概率池 100,000 次模拟结果分布`、副标题 `Tauri v2 · Canvas 2D · WebView2 SharedBuffer 正式导出实测`、模拟目标 `达成加权概率池目标条件`、单位 `抽`），确保渲染端实际加载随包 `SourceHanSansSC` 与 `JetBrains Mono` 字体并完整绘制页头、阶梯曲线、全部 8 处分位 marker、右侧统计栏与终止原因分布条。

每次导出通过渲染端 `MutationObserver` 以 `performance.now()` 记录 `.export-overlay[data-phase="started"]` 出现至 `.export-notice[data-kind="success"]` 出现的墙钟间隔（不含原生 Windows 目录选择对话框交互时间）；后台每 `60 ms` 采样 `gachasimulate.exe`（Rust 宿主）、其 WebView2 子进程树与 `ffmpeg.exe` 的 Working Set。代表性产物经 `ffprobe` 校验为 `h264`、`3840x2160`、`yuv420p`、`60/1`、`60` 帧，每次输出大小完全一致（MP4 `475,869 B`、PNG `1,623,088 B`）。

#### 1. MP4 单格式（`475,869 B`）

| 轮次 | 墙钟耗时 ms | Rust 宿主峰值 MiB | WebView2 子树峰值 MiB | 应用树合计峰值 MiB | FFmpeg 峰值 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Warmup（不计入统计） | 4,462.2 | 145.4 | 816.1 | 961.4 | 3,460.4 |
| Run 1 | 3,935.3 | 147.0 | 775.9 | 922.8 | 2,981.9 |
| Run 2 | 3,484.7 | 147.5 | 781.5 | 929.0 | 2,930.2 |
| Run 3 | 3,668.7 | 147.6 | 749.8 | 897.4 | 2,725.9 |
| Run 4 | 3,527.5 | 148.2 | 759.9 | 908.1 | 3,460.2 |
| Run 5 | 3,973.7 | 148.6 | 817.0 | 965.6 | 3,157.7 |
| **中位数** | **3,668.7** | **147.6** | **775.9** | **922.8** | **2,981.9** |

#### 2. PNG 单格式（第 57 帧，`1,623,088 B`）

| 轮次 | 墙钟耗时 ms | Rust 宿主峰值 MiB | WebView2 子树峰值 MiB | 应用树合计峰值 MiB | FFmpeg 峰值 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Warmup（不计入统计） | 252.3 | 123.0 | 735.9 | 858.5 | 0.0 |
| Run 1 | 275.8 | 123.8 | 629.5 | 747.5 | 0.0 |
| Run 2 | 240.7 | 123.7 | 635.3 | 753.5 | 0.0 |
| Run 3 | 196.7 | 124.0 | 638.7 | 757.8 | 0.0 |
| Run 4 | 261.7 | 124.5 | 637.7 | 756.4 | 0.0 |
| Run 5 | 239.3 | 124.3 | 652.8 | 770.6 | 0.0 |
| **中位数** | **240.7** | **124.0** | **637.7** | **756.4** | **0.0** |

#### 3. MP4 + PNG 双格式（`475,869 B` + `1,623,088 B`）

| 轮次 | 墙钟耗时 ms | Rust 宿主峰值 MiB | WebView2 子树峰值 MiB | 应用树合计峰值 MiB | FFmpeg 峰值 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Warmup（不计入统计） | 3,584.4 | 150.9 | 798.7 | 949.0 | 3,282.2 |
| Run 1 | 3,852.9 | 151.5 | 802.0 | 952.6 | 3,192.8 |
| Run 2 | 3,932.0 | 151.4 | 790.4 | 941.8 | 3,445.7 |
| Run 3 | 3,719.9 | 152.1 | 779.9 | 931.1 | 3,454.8 |
| Run 4 | 3,773.9 | 151.8 | 805.6 | 956.6 | 2,866.0 |
| Run 5 | 3,601.8 | 151.8 | 805.9 | 956.9 | 3,470.6 |
| **中位数** | **3,773.9** | **151.8** | **802.0** | **952.6** | **3,445.7** |

## 二、阶段 3A 像素传输路线对照（Raw IPC vs WebView2 SharedBuffer）

在阶段 3A 实现正式导出宿主前，我们在同一 Windows x64 主机与真实 Tauri Release 壳 + Edge WebView2 `158.0.4370.45` + 随包 FFmpeg `9.0.1` 上，用带 8-bit 帧号探针的轻量 3840×2160 Canvas 跑通完整 60 帧（单帧 `33,177,600 B` ≈ `31.6 MiB`，全段约 `1.85 GiB`）并以外部 FFmpeg `9.0.2` 解码核对 `0..59` 完整帧序，直接决定阶段 3C 的生产传输协议：

| 指标（3840×2160 × 60 帧 = 1.85 GiB） | Tauri `InvokeBody::Raw`（`http://ipc.localhost`） | WebView2 `ICoreWebView2SharedBuffer` | 变化 |
| --- | ---: | ---: | ---: |
| 总墙钟耗时 | 105,562.7 ms | **2,516.5 ms** | **快 41.9×** |
| Canvas 绘制（60 帧合计，轻量探针画布） | 16.6 ms | 18.9 ms | 同级 |
| `getImageData` 读回（60 帧合计） | 939.3 ms | 1,042.8 ms | 同级 |
| 拷贝入共享槽（`Uint8Array.set`，60 帧合计） | — | 165.6 ms | 新增（占比 6.6%） |
| 估算纯 IPC 往返耗时（60 帧合计） | **103,341.9 ms** | **339.9 ms** | **快 304×** |
| Rust 写入 FFmpeg `stdin`（60 帧合计） | 436.6 ms | 253.4 ms | 快 1.72× |
| FFmpeg 封装收尾（`finalize`） | 544.1 ms | 434.6 ms | 同级 |
| 宿主峰值工作集（`gachasimulate.exe`） | 334.2 MiB | **270.7 MiB** | -19.0% |
| FFmpeg 峰值工作集 | 3,327.8 MiB | 3,351.2 MiB | 持平 |
| 输出 MP4 字节数 | 68,841 B | 68,841 B | 逐字节一致 |

**结论与拆解洞察**：

1. **WebView2 `http://ipc.localhost` 原始二进制吞吐瓶颈**：60 帧共 `1.85 GiB` 经 HTTP IPC 传输耗时 `103.3 s`（有效吞吐约 `18 MiB/s`），完全不可用于生产导出；切换至 Windows 原生 `ICoreWebView2SharedBuffer` 后，33 MiB 帧像素经共享内存零 IPC 拷贝交由 Rust 直接写入 FFmpeg `stdin`，IPC 仅传递小 JSON 帧号确认，端到端缩短至 `2.52 s`。
2. **正式 Canvas 2D 画面与 3A 探针画布的耗时差（`3.67 s` vs `2.52 s`）**：多出的约 `1.15 s`（约 `19 ms/帧`）来自正式画面真实 4K 文字排版（思源黑体 + JetBrains Mono）、阶梯曲线/面积渐变、marker 引导线、统计栏与更高复杂度帧面的 H.264 编码压缩开销（正式 MP4 为 `475.9 KB`，探针 MP4 为 `68.8 KB`）。
3. **单帧 PNG 不走共享缓冲区**：正式 PNG 单格式导出仅需传输约 `1.62 MB` 压缩字节，直接走 Tauri Raw IPC，总耗时仅 `240.7 ms`，避免额外分配 33 MiB 共享内存与启动 FFmpeg；双格式导出复用第 57 帧单次绘制（先编码 PNG 再读回 RGBA），因此双格式相对 MP4 单格式仅增加约 `105 ms`（主要是 `canvas.toBlob("image/png")` 与小文件落盘）。

## 性能提升归因与口径边界

### 主要加速与内存下降来源

1. **消除隐藏渲染窗口与整页 PNG 编解码往返**：旧 Electron 路线需额外维护一个 3840×2160 隐藏 BrowserWindow 渲染 React + Recharts SVG/DOM，每帧经 CDP `Page.captureScreenshot` 做一次 4K PNG 压缩编码并通过 DevTools 协议传输，再由 FFmpeg 对 60 张 4K PNG 逐张解码回 YUV；新路线在应用级离屏 Canvas 2D 直接绘制并读回 RGBA，通过 WebView2 SharedBuffer 直接送入 FFmpeg `rawvideo` 管道，彻底省去 60 次 4K PNG 编码 + 60 次 FFmpeg PNG 解码与第二套渲染进程。
2. **消除双份 Chromium 进程树常驻开销**：Tauri v2 复用系统 Edge WebView2 Runtime 且导出不再拉起隐藏窗口，应用树峰值工作集从 Electron Phase 0 的约 `2.95 GiB` 降至 `923–953 MiB`（Rust 宿主进程仅约 `148–152 MiB`）。

### 对比边界与已知限制

- **输入场景并非逐字节同一份 GSR**：旧 Electron 阶段 D 与 Phase 0 的测试夹具和临时 harness 已在旧实现退场时移除，本文直接引用 [ELECTRON_EXPORT_EXPERIMENTS.md](ELECTRON_EXPORT_EXPERIMENTS.md) 归档的同机历史测量结果；新 Tauri `v0.4.0` 使用仓库固定基准 `benchmark/cases/weighted_pool`（`100,000 runs`）加完整中文展示字段实测，两端均为 3840×2160、60 FPS、60 帧、CRF 18、`yuv420p` 正式画面。
- **内存采样粒度差异**：新 Tauri `v0.4.0` 正式测量以 `60 ms` 间隔通过 `Win32_Process.WorkingSetSize` 轮询整个进程树并取峰值；由于 FFmpeg 在部分轮次编码收尾极快，各轮次采样值在 `2,726–3,471 MiB` 间存在采样窗口波动（表内已同时列出中位数与最大值），实测上界应以最大值（应用树 `965.6 MiB`、FFmpeg `3,470.6 MiB`）与 3A 内核 `PeakWorkingSetSize`（宿主 `270.7 MiB`、FFmpeg `3,351.2 MiB`）联合参考。
- **并发与系统版本差异**：旧基线测于 Windows 11 `26200`、Chromium `150`；新数据测于 Windows 11 `26300`、Edge WebView2 `158`。本轮仅覆盖空闲导出场景；并发模拟/分析叠加载荷未在本报告中重测。
- **关联文档**：计算与分析链路迁移性能见 [C++ / Rust 模拟—统计链路性能基线](CPP_RUST_PERFORMANCE_BASELINE.md)；整体迁移方案与验收记录见 [Tauri、Rust 与 Canvas 迁移设计](../active/TAURI_RUST_CANVAS_MIGRATION.md)。
