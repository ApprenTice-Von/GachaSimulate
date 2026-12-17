# GachaSimulate

[简体中文](<README.md>) | English

GachaSimulate is a desktop app for running Monte Carlo simulations of gacha pulls. Define your own rules, explore the distribution and quantiles of item counts, and see why simulation runs ended.

## Highlights

- Define gacha rules in YAML and choose which item to track.
- The Rust engine compiles rules, runs simulations across multiple threads, and analyzes results in chunks as they arrive. Each run has a deterministic random stream based on its index, and large integer totals stay exact.
- The Tauri v2 desktop app lets you install configurations or load them from a local folder, run simulations, visualize distributions with Canvas 2D, and edit chart text in place.
- Export 4K PNG images and 60 FPS H.264 MP4 videos using WebView2 SharedBuffer and the bundled FFmpeg.

## Quick start

### Download and install

Download the Windows x64 installer (`GachaSimulate_<version>_x64-setup.exe`) from [GitHub Releases](<https://github.com/Apprentice-Geo/GachaSimulate/releases>). Run the installer, then launch GachaSimulate.

### Run your first simulation

1. Open **配置仓库** (Configuration repository) and install a configuration. The default source is [GachaSimulate-Configs](<https://github.com/Apprentice-Geo/GachaSimulate-Configs>). If you already have a local configuration, click **选择本地目录** (Select local folder).
2. Open **运行模拟** (Run simulation). Choose a configuration, a stopping condition, and an item to track. Set the number of runs and click **启动模拟** (Start simulation).
3. When the status changes to **已完成** (Completed), click **查看本次结果** (View results) to explore the distribution. To find the saved GSR file, click **打开结果目录** (Open results folder).

On the results screen, click **编辑** (Edit) to change the title, units, and descriptions. Keep each field to one line and shorten any text that does not fit. Changes save automatically when you leave a field. Click **完成编辑** (Done editing) to return to the results view. Open **图表预览** (Chart preview) to view the static distribution chart on its own.

Open **设置** (Settings) at the bottom of the sidebar to switch the workspace theme or find the app version, licenses, and project links. The results screen and exported images and videos always use the dark theme.

### Run from source

The supported development platform is Windows x64. Follow the [prerequisites in Development Checks](<docs/DEVELOPMENT_CHECKS.md#前置准备>) (in Chinese) to set up Node.js, pnpm, and the stable Rust toolchain. Run these commands from the repository root.

```powershell
# Install frontend dependencies
pnpm install --frozen-lockfile

# Launch the Tauri desktop app (automatically builds and stages gachasimulate-worker)
pnpm run dev
```

## License

The project's own code and content are licensed under the [GNU General Public License v3.0 or later](<LICENSE.txt>). Third-party components retain their respective licenses. See [Third-party notices](<THIRD_PARTY_NOTICES.md>) for details.
