# GachaSimulate

可配置的 Monte Carlo 抽卡模拟与多图表结果可视化桌面工具，用于分析抽卡规则下的核心分位指标、累计分布、概率分布、条件达成率与终止原因。

## 亮点

- 使用 YAML 描述抽卡规则，自由选择需要统计的物品。
- Rust 编译、模拟与流式分块分析核心，支持多线程、按序号确定性随机流与超大累计数值精确统计。
- Tauri v2 桌面工作台集成配置安装、本地目录加载、模拟运行、原位文案编辑与四类 Canvas 2D 可视化画面：静态**核心指标总览**，以及**累计分布（CDF）**、**概率分布（PMF）**、**条件达成率（Hazard）**三张动态分析图。
- 在「图表预览」检查器中按需调整横轴截断范围、标记层级、分箱步长、参考线、Wilson 95% 置信带与低样本尾部显示，并支持一键复制上下文读数。
- 基于 WebView2 SharedBuffer 与随包 FFmpeg，支持高速导出 4K PNG 静帧（全部图表）与 60 FPS H.264 MP4 动画（动态分析图）。

## 快速开始

### 下载安装

从 [GitHub Releases](<https://github.com/ApprenTice-Von/GachaSimulate/releases>) 下载 Windows x64 安装包（`GachaSimulate_<version>_x64-setup.exe`），安装后启动应用。

### 运行第一次模拟

1. 打开「配置仓库」，选择配置并安装。默认来源为 [GachaSimulate-Configs](<https://github.com/ApprenTice-Von/GachaSimulate-Configs>)。已有本地配置时，也可以点击「选择本地目录」。
2. 进入「运行模拟」，选好配置、终止条件和统计物品，设置模拟次数后点击「启动模拟」。
3. 状态变为「已完成」后，点击「查看本次结果」进入结果可视化，默认展示静态「核心指标」总览，可在顶栏切换至「累计分布」「概率分布」或「条件达成率」。需要找到保存的 GSR 文件时，点击「打开结果目录」。

在「完整画面」点击「编辑」可原位修改标题、副标题、目标、统计物品名称、单位（条件达成率除外）以及当前图表的底部说明。每个字段请控制在一行内，画面放不下时请缩短文案。编辑仅实时预览草稿，点击「保存」（或按 `Ctrl+S`）或「完成编辑」写入配置，也可随时点击「放弃更改」还原。

切换至「图表预览」可在右侧检查器调整各分析图的显示参数、查看上下文读数并一键复制；参数调整同样在顶栏显式保存或放弃。点击「导出素材」可导出当前画面的 4K PNG 静帧，动态分析图同时支持导出 60 FPS MP4 动画。

侧栏底部的「设置」可以切换工作台主题，打开应用数据目录与运行日志目录，查看软件版本、随包许可证和项目链接。已安装版本同时支持在资源管理器中双击 `.gsr` 文件或直接拖入窗口打开结果可视化。结果画面与导出素材支持独立的浅色/深色主题，可在结果可视化顶栏切换并随结果配置保存。

### 从源码运行

开发基准为 Windows x64。先按 [Development Checks](<docs/DEVELOPMENT_CHECKS.md#前置准备>) 准备 Node.js、pnpm 与 Rust stable 工具链，然后在仓库根目录执行：

```powershell
# 安装前端依赖
pnpm install --frozen-lockfile

# 启动 Tauri 桌面应用（自动构建并暂存 gachasimulate-worker）
pnpm run dev
```

## 许可证

项目自有内容采用 [GNU General Public License v3.0 or later](<LICENSE.txt>)；第三方组件继续适用各自许可证，详见 [第三方声明](<THIRD_PARTY_NOTICES.md>)。
