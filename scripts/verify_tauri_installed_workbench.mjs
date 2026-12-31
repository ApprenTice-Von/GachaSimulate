import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

import {
  checkInstalledPackage,
  checkNoPreexistingInstall,
  installSilently,
  projectRoot,
  resolveInstallerPath,
  runPwsh,
  uninstallBestEffort,
} from "./verify_tauri_windows_package.mjs";

const bundledFfprobe = path.join(
  projectRoot,
  "build",
  "ffmpeg",
  "win32-x64",
  "bin",
  "ffprobe.exe",
);
const captureDir = process.env.GACHASIMULATE_M3_CAPTURE_DIR || "";

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function spawnPwshAsync(script, extraEnv = undefined) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn("pwsh", ["-NoProfile", "-EncodedCommand", encoded], {
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err += String(d)));
    child.once("exit", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`pwsh failed (${code}): ${err || out}`));
    });
  });
}

/**
 * Automates the real Windows Vista+ IFileDialog ("选择导出目录")
 * owned by `pid` using UIAutomation with Win32 fallback.
 */
function driveNativeFileDialogAsync(pid, dialogTitle, targetPath) {
  const script = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class NativeDialogDriver {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  const uint WM_SETTEXT = 0x000C;
  const uint BM_CLICK = 0x00F5;

  public static IntPtr FindDialog(uint targetPid, string expectedTitle) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == targetPid && IsWindowVisible(h)) {
        var cls = new StringBuilder(64);
        GetClassName(h, cls, cls.Capacity);
        var title = new StringBuilder(256);
        GetWindowText(h, title, title.Capacity);
        if (cls.ToString() == "#32770" && title.ToString() == expectedTitle) {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static bool FillAndAccept(IntPtr dlg, string pathValue) {
    IntPtr edit = IntPtr.Zero;
    IntPtr okBtn = IntPtr.Zero;
    EnumChildWindows(dlg, (child, l) => {
      int id = GetDlgCtrlID(child);
      var cls = new StringBuilder(64);
      GetClassName(child, cls, cls.Capacity);
      if (id == 1152 && cls.ToString() == "Edit") {
        edit = child;
      } else if (id == 1 && cls.ToString() == "Button") {
        okBtn = child;
      }
      return true;
    }, IntPtr.Zero);

    if (edit == IntPtr.Zero) {
      EnumChildWindows(dlg, (child, l) => {
        var cls = new StringBuilder(64);
        GetClassName(child, cls, cls.Capacity);
        if (cls.ToString() == "Edit" && IsWindowVisible(child)) {
          edit = child;
        }
        return true;
      }, IntPtr.Zero);
    }
    if (edit == IntPtr.Zero || okBtn == IntPtr.Zero) return false;

    SendMessage(edit, WM_SETTEXT, IntPtr.Zero, pathValue);
    Thread.Sleep(150);
    PostMessage(okBtn, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
    return true;
  }
}
'@
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$deadline = (Get-Date).AddSeconds(20)
$dlg = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  $dlg = [NativeDialogDriver]::FindDialog([uint32]$env:GS_PID, $env:GS_DLG_TITLE)
  if ($dlg -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 120
}
if ($dlg -eq [IntPtr]::Zero) { throw "Timed out waiting for native dialog: $($env:GS_DLG_TITLE)" }
Start-Sleep -Milliseconds 300
$root = [System.Windows.Automation.AutomationElement]::FromHandle($dlg)
$editEl = $null
foreach ($aid in @("1152", "1148")) {
  $cond = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $aid)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit))
  )
  $editEl = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if ($null -ne $editEl) { break }
}
if ($null -ne $editEl) {
  $editEl.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($env:GS_TARGET_PATH)
} else {
  [NativeDialogDriver]::FillAndAccept($dlg, $env:GS_TARGET_PATH) | Out-Null
}
Start-Sleep -Milliseconds 200
$okCond = New-Object System.Windows.Automation.AndCondition(
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, "1")),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))
)
$okBtn = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $okCond)
$closeDeadline = (Get-Date).AddSeconds(12)
while ((Get-Date) -lt $closeDeadline) {
  if ($null -ne $okBtn) {
    try { $okBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {}
  } else {
    [NativeDialogDriver]::FillAndAccept($dlg, $env:GS_TARGET_PATH) | Out-Null
  }
  Start-Sleep -Milliseconds 300
  if ([NativeDialogDriver]::FindDialog([uint32]$env:GS_PID, $env:GS_DLG_TITLE) -eq [IntPtr]::Zero) { exit 0 }
}
throw "Native dialog did not close after accepting: $($env:GS_DLG_TITLE)"
`;
  return spawnPwshAsync(script, {
    GS_PID: String(pid),
    GS_DLG_TITLE: dialogTitle,
    GS_TARGET_PATH: targetPath,
  });
}

function postWmCloseToWindow(pid) {
  runPwsh(`
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WinCloseHelper {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public static IntPtr Find(uint targetPid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == targetPid && IsWindowVisible(h)) {
        var sb = new StringBuilder(256); GetWindowText(h, sb, sb.Capacity);
        if (sb.ToString() == title) { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$h = [WinCloseHelper]::Find(${pid}, 'GachaSimulate')
if ($h -eq [IntPtr]::Zero) { throw 'Main window handle not found for WM_CLOSE' }
if (-not [WinCloseHelper]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'PostMessage WM_CLOSE failed' }
`);
}

function assertNoStrayInstalledProcesses(workerExe, ffmpegExe) {
  const escapedWorker = workerExe.replace(/'/g, "''");
  const escapedFfmpeg = ffmpegExe.replace(/'/g, "''");
  runPwsh(`
$expectedWorker = [System.IO.Path]::GetFullPath('${escapedWorker}')
$expectedFfmpeg = [System.IO.Path]::GetFullPath('${escapedFfmpeg}')
$w = @(Get-Process -Name 'gachasimulate-worker' -ErrorAction SilentlyContinue | Where-Object {
  try { [System.IO.Path]::GetFullPath($_.Path) -eq $expectedWorker } catch { $false }
})
if ($w.Count -gt 0) { throw "Stray installed worker process remained: $($w.Count)" }
$f = @(Get-Process -Name 'ffmpeg' -ErrorAction SilentlyContinue | Where-Object {
  try { [System.IO.Path]::GetFullPath($_.Path) -eq $expectedFfmpeg } catch { $false }
})
if ($f.Count -gt 0) { throw "Stray installed ffmpeg process remained: $($f.Count)" }
exit 0
`);
}

function assertPngDimensions(pngBuf, expectedWidth, expectedHeight) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(pngBuf.length >= 33, "PNG too small");
  assert.ok(pngBuf.subarray(0, 8).equals(sig), "Invalid PNG signature");
  assert.equal(pngBuf.toString("ascii", 12, 16), "IHDR");
  assert.equal(pngBuf.readUInt32BE(16), expectedWidth);
  assert.equal(pngBuf.readUInt32BE(20), expectedHeight);
}

function probeMp4(mp4Path) {
  const stdout = execFileSync(
    bundledFfprobe,
    [
      "-v",
      "error",
      "-count_frames",
      "-show_entries",
      "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,nb_read_frames",
      "-of",
      "json",
      mp4Path,
    ],
    { encoding: "utf8" },
  );
  const report = JSON.parse(stdout);
  const videos = report.streams.filter((s) => s.codec_type === "video");
  const audios = report.streams.filter((s) => s.codec_type === "audio");
  assert.equal(videos.length, 1);
  assert.equal(audios.length, 0);
  assert.deepEqual(
    {
      codec_name: videos[0].codec_name,
      width: videos[0].width,
      height: videos[0].height,
      pix_fmt: videos[0].pix_fmt,
      r_frame_rate: videos[0].r_frame_rate,
      nb_read_frames: videos[0].nb_read_frames,
    },
    {
      codec_name: "h264",
      width: 3840,
      height: 2160,
      pix_fmt: "yuv420p",
      r_frame_rate: "60/1",
      nb_read_frames: "60",
    },
  );
  return videos[0];
}

async function waitForCdp(port, child, getSpawnError) {
  const timeoutMs = 20_000;
  const deadline = Date.now() + timeoutMs;
  let lastProbe = "no response";
  while (Date.now() < deadline) {
    const spawnError = getSpawnError();
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Installed app exited before CDP was ready (code=${child.exitCode}, signal=${child.signalCode})`,
      );
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1_000),
      });
      await response.body?.cancel();
      if (response.ok) return;
      lastProbe = `HTTP ${response.status}`;
    } catch (error) {
      lastProbe = error.cause?.code ?? error.message;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(
    `Timed out waiting for WebView2 CDP on port ${port} after ${timeoutMs} ms (last probe: ${lastProbe})`,
  );
}

async function launchInstalledApp({
  appExe,
  dataDir,
  workerExe,
  ffmpegExe,
  webview2Profile,
}) {
  const port = await findFreePort();
  const isolatedPath = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
  const browserArguments = `--remote-debugging-port=${port}`;
  const child = spawn(appExe, [], {
    env: {
      ...process.env,
      Path: isolatedPath,
      PATH: isolatedPath,
      GACHASIMULATE_DATA_DIR: dataDir,
      WEBVIEW2_USER_DATA_FOLDER: webview2Profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArguments,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let spawnError;
  let stderr = "";
  child.once("error", (error) => {
    spawnError = error;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  let browser;
  try {
    await waitForCdp(port, child, () => spawnError);
    // WebView2 can reject browser-context overrides such as download behavior.
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
      noDefaults: true,
    });
  } catch (error) {
    const appState = `pid=${child.pid}, exit=${child.exitCode}, signal=${child.signalCode}`;
    child.kill();
    throw new Error(
      `${error.message}\n${appState}\nApp data: ${dataDir}\nWebView2 profile: ${webview2Profile}\nApp stderr: ${stderr.trim() || "(empty)"}`,
    );
  }
  const deadline = Date.now() + 15_000;
  let page = null;
  while (Date.now() < deadline) {
    for (const ctx of browser.contexts()) {
      for (const candidate of ctx.pages()) {
        if (candidate.url().includes("tauri.localhost")) {
          page = candidate;
          break;
        }
      }
      if (page) break;
    }
    if (page) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(page, "Installed Tauri WebView2 page did not open");

  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#root > *", { timeout: 15_000 });

  async function closeGracefully() {
    await browser.close();
    postWmCloseToWindow(child.pid);
    const result = await Promise.race([
      exited,
      new Promise((_, rej) =>
        setTimeout(
          () => rej(new Error("Timed out waiting for WM_CLOSE exit")),
          10_000,
        ),
      ),
    ]);
    assert.equal(
      result.code,
      0,
      `Expected exit code 0, got ${JSON.stringify(result)}`,
    );
    assertNoStrayInstalledProcesses(workerExe, ffmpegExe);
  }

  return { child, browser, page, consoleErrors, pageErrors, closeGracefully };
}

async function writeOfflineLocalConfig(localRoot, id) {
  const dir = path.join(localRoot, id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "manifest.yaml"),
    [
      `id: ${id}`,
      `name: 离线冒烟校验配置`,
      `description: 离线核心冒烟验收用最小合法配置`,
      `terminations:`,
      `  - file: termination.yaml`,
      `    name: 多点分布验收`,
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "config.yaml"),
    [
      `schema_version: 3`,
      `items:`,
      `  - draws: 抽卡次数`,
      `  - five_star: 五星目标`,
      `pools:`,
      `  - id: main`,
      `    entries:`,
      `      - probability: 0.2`,
      `        do:`,
      `          - draws += 1`,
      `          - five_star += 1`,
      `      - probability: 0.8`,
      `        do:`,
      `          - draws += 1`,
      `initial:`,
      `  - draws = 0`,
      `  - five_star = 0`,
      `every_draw: []`,
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "termination.yaml"),
    [`finish: {when: five_star >= 1, stop: done}`, ""].join("\n"),
    "utf8",
  );
}

async function main() {
  checkNoPreexistingInstall();
  const installer = await resolveInstallerPath();
  if (captureDir) await fs.mkdir(captureDir, { recursive: true });

  const testRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "gachasimulate-installed-"),
  );
  const installRoot = path.join(testRoot, "install");
  const dataDir = path.join(testRoot, "data");
  const localConfigsRoot = path.join(testRoot, "local-configs");
  const exportDir = path.join(testRoot, "export");
  const appExe = path.join(installRoot, "GachaSimulate.exe");
  const workerExe = path.join(installRoot, "gachasimulate-worker.exe");
  const ffmpegExe = path.join(installRoot, "ffmpeg", "bin", "ffmpeg.exe");
  const configId = "offline-smoke";

  try {
    installSilently(installer, installRoot);
    checkInstalledPackage(installRoot);
    await fs.mkdir(exportDir, { recursive: true });
    await fs.mkdir(path.join(dataDir, "configs"), { recursive: true });
    await writeOfflineLocalConfig(localConfigsRoot, configId);
    await fs.writeFile(
      path.join(dataDir, "configs", "local-config.json"),
      JSON.stringify({ localDirectory: localConfigsRoot }),
      "utf8",
    );

    const app = await launchInstalledApp({
      appExe,
      dataDir,
      workerExe,
      ffmpegExe,
      webview2Profile: path.join(testRoot, "webview2"),
    });

    let loadedFamilies = [];
    try {
      const fontsLoaded = await app.page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].map((font) => ({
          family: font.family,
          weight: font.weight,
          status: font.status,
        }));
      });
      loadedFamilies = [
        ...new Set(
          fontsLoaded
            .filter((f) => f.status === "loaded")
            .map((f) => f.family.replace(/^["']|["']$/g, "")),
        ),
      ].sort();
      assert.ok(
        loadedFamilies.includes("JetBrains Mono") &&
          loadedFamilies.includes("IBM Plex Sans SC"),
        `Expected bundled fonts loaded, got: ${JSON.stringify(fontsLoaded)}`,
      );

      // 1. Load local config & run simulation
      const configSelect = app.page.getByTestId("simulation-config-select");
      await configSelect.waitFor({ timeout: 10_000 });
      await configSelect.selectOption(`local:${configId}`);
      await app.page.getByTestId("simulation-runs-input").fill("200");
      await app.page.getByTestId("simulation-start-button").click();

      const resultsDir = path.join(dataDir, "results");
      const statusBadge = app.page.getByTestId("simulation-status-badge");
      let gsrPath = "";
      const simDeadline = Date.now() + 30_000;
      while (Date.now() < simDeadline) {
        const entries = (await fs.readdir(resultsDir).catch(() => [])).filter(
          (name) => name.endsWith(".gsr"),
        );
        const status = await statusBadge.getAttribute("data-status");
        if (entries.length > 0 && status === "completed") {
          gsrPath = path.join(resultsDir, entries.sort().at(-1));
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(gsrPath, "Timed out waiting for completed GSR");

      // 2. Open result visualization (default static summary) & inline edit + save DisplayConfig v3
      await app.page.getByTestId("simulation-view-result-button").click();
      await app.page.getByTestId("visualize-canvas").waitFor({
        timeout: 15_000,
      });
      await app.page
        .locator('[data-testid="visualize-root"][data-animation-state="idle"]')
        .waitFor({ timeout: 10_000 });
      assert.equal(
        await app.page
          .getByTestId("visualize-chart-summary")
          .getAttribute("aria-pressed"),
        "true",
        "Expected default visualization chart to be summary",
      );
      assert.equal(
        await app.page.getByTestId("visualize-replay-button").count(),
        0,
        "Expected replay button to be hidden on static summary chart",
      );
      const expectedCanvasTheme = await app.page.evaluate(
        () => document.body.dataset.workbenchTheme,
      );
      assert.ok(
        expectedCanvasTheme === "light" || expectedCanvasTheme === "dark",
        `Expected valid workbench theme, got: ${expectedCanvasTheme}`,
      );
      assert.equal(
        await app.page
          .getByTestId("visualize-root")
          .getAttribute("data-canvas-theme"),
        expectedCanvasTheme,
        "Expected fresh result canvas theme to default to active workbench theme",
      );
      assert.equal(
        await app.page
          .getByTestId(`viz-theme-${expectedCanvasTheme}`)
          .getAttribute("aria-pressed"),
        "true",
        "Expected toolbar canvas theme toggle to match default canvas theme",
      );

      await app.page.getByTestId("visualize-edit-button").click();
      const titleInput = app.page.getByTestId("visualize-field-title");
      await titleInput.waitFor({ timeout: 5_000 });
      await titleInput.fill("离线核心冒烟标题验收");
      await app.page
        .getByTestId("visualize-field-subtitle")
        .fill("Canvas 2D + WebView2 SharedBuffer + 随包 FFmpeg");
      await app.page
        .getByTestId("visualize-field-target")
        .fill("验证编辑保存与 4K 导出");
      await app.page
        .getByTestId("visualize-field-result-item-name")
        .fill("抽卡次数");
      await app.page.getByTestId("visualize-field-result-item-unit").fill("抽");
      await app.page
        .getByTestId("visualize-field-note")
        .fill("原位编辑保存验收说明。");

      const sidecarPath = gsrPath.replace(/\.gsr$/i, ".visualize.json");
      assert.ok(
        !existsSync(sidecarPath),
        "Sidecar must not be written before explicit Save / 完成编辑",
      );
      if (captureDir) {
        await app.page.screenshot({
          path: path.join(captureDir, "installed-edit.png"),
        });
      }
      await app.page.getByTestId("visualize-finish-edit-button").click();
      await app.page
        .getByTestId("visualize-export-button")
        .waitFor({ timeout: 10_000 });

      const savedSidecar = JSON.parse(await fs.readFile(sidecarPath, "utf8"));
      assert.equal(savedSidecar.display_version, 3);
      assert.equal(savedSidecar.theme, expectedCanvasTheme);
      assert.equal(savedSidecar.title, "离线核心冒烟标题验收");
      assert.equal(savedSidecar.result_item_unit, "抽");
      assert.equal(
        savedSidecar.charts?.summary?.note,
        "原位编辑保存验收说明。",
      );

      if (captureDir) {
        await app.page.screenshot({
          path: path.join(captureDir, "installed-visualize.png"),
        });
      }

      // 3a. Static summary 4K PNG-only export (MP4 disabled)
      await app.page.getByTestId("visualize-export-button").click();
      const summaryNameInput = app.page.getByTestId("export-base-name-input");
      await summaryNameInput.waitFor({ timeout: 5_000 });
      assert.ok(
        (await summaryNameInput.inputValue()).endsWith("_summary"),
        "Expected summary export base name suffix",
      );
      const summaryMp4Box = app.page.getByTestId("export-format-mp4");
      const summaryPngBox = app.page.getByTestId("export-format-png");
      assert.equal(
        await summaryMp4Box.isDisabled(),
        true,
        "Expected MP4 export to be disabled for static summary chart",
      );
      assert.equal(await summaryMp4Box.isChecked(), false);
      assert.equal(await summaryPngBox.isChecked(), true);
      await summaryNameInput.fill("offline-smoke-4k-summary");

      const summaryDlgPromise = driveNativeFileDialogAsync(
        app.child.pid,
        "选择导出目录",
        exportDir,
      );
      await app.page.getByTestId("export-choose-directory-button").click();
      await summaryDlgPromise;

      await app.page
        .locator('[data-testid="export-notice"][data-kind="success"]')
        .waitFor({ timeout: 45_000 });
      await app.page.getByTestId("export-notice-dismiss").click();

      const exportedSummaryPngPath = path.join(
        exportDir,
        "offline-smoke-4k-summary.png",
      );
      const unexpectedSummaryMp4Path = path.join(
        exportDir,
        "offline-smoke-4k-summary.mp4",
      );
      assertPngDimensions(
        await fs.readFile(exportedSummaryPngPath),
        3840,
        2160,
      );
      assert.equal(existsSync(unexpectedSummaryMp4Path), false);

      // 3b. Switch to dynamic CDF chart and verify 4K MP4 + PNG export + ffprobe metadata
      await app.page.getByTestId("visualize-chart-cdf").click();
      assert.equal(
        await app.page
          .getByTestId("visualize-chart-cdf")
          .getAttribute("aria-pressed"),
        "true",
      );
      await app.page
        .locator('[data-testid="visualize-canvas"][data-chart-type="cdf"]')
        .waitFor({ timeout: 5_000 });
      await app.page
        .locator('[data-testid="visualize-root"][data-animation-state="idle"]')
        .waitFor({ timeout: 10_000 });

      await app.page.getByTestId("visualize-export-button").click();
      const nameInput = app.page.getByTestId("export-base-name-input");
      await nameInput.waitFor({ timeout: 5_000 });
      assert.ok(
        (await nameInput.inputValue()).endsWith("_cdf"),
        "Expected CDF export base name suffix",
      );
      const mp4Box = app.page.getByTestId("export-format-mp4");
      const pngBox = app.page.getByTestId("export-format-png");
      assert.equal(await mp4Box.isDisabled(), false);
      if (!(await mp4Box.isChecked())) await mp4Box.click();
      if (!(await pngBox.isChecked())) await pngBox.click();
      await nameInput.fill("offline-smoke-4k");

      const dlgPromise = driveNativeFileDialogAsync(
        app.child.pid,
        "选择导出目录",
        exportDir,
      );
      await app.page.getByTestId("export-choose-directory-button").click();
      await dlgPromise;

      await app.page
        .locator('[data-testid="export-notice"][data-kind="success"]')
        .waitFor({ timeout: 45_000 });
      await app.page.getByTestId("export-notice-dismiss").click();

      const exportedPngPath = path.join(exportDir, "offline-smoke-4k.png");
      const exportedMp4Path = path.join(exportDir, "offline-smoke-4k.mp4");
      assertPngDimensions(await fs.readFile(exportedPngPath), 3840, 2160);
      probeMp4(exportedMp4Path);

      const exportFiles = await fs.readdir(exportDir);
      assert.ok(
        !exportFiles.some((f) => f.includes(".partial.")),
        `Leftover temp export files: ${exportFiles}`,
      );

      // 4. Verify rotating log file and single-instance .gsr activation handoff
      const logFilePath = path.join(dataDir, "logs", "gachasimulate.log");
      const logStat = await fs.stat(logFilePath);
      assert.ok(
        logStat.isFile() && logStat.size > 0,
        `Expected non-empty log file at ${logFilePath}`,
      );

      await app.page.getByTestId("nav-simulation").click();
      await app.page
        .getByTestId("simulation-config-select")
        .waitFor({ timeout: 5_000 });

      const isolatedPath = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
      const secondaryExit = await new Promise((resolve, reject) => {
        const secondary = spawn(appExe, [gsrPath], {
          env: {
            ...process.env,
            Path: isolatedPath,
            PATH: isolatedPath,
            GACHASIMULATE_DATA_DIR: dataDir,
            WEBVIEW2_USER_DATA_FOLDER: path.join(
              testRoot,
              "webview2-secondary",
            ),
          },
          stdio: "ignore",
        });
        const timer = setTimeout(() => {
          try {
            secondary.kill();
          } catch {
            // ignore
          }
          reject(
            new Error("Timed out waiting for secondary instance delegation"),
          );
        }, 15_000);
        secondary.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        secondary.once("exit", (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal });
        });
      });
      assert.equal(
        secondaryExit.code,
        0,
        `Expected secondary instance to delegate with exit 0, got ${JSON.stringify(secondaryExit)}`,
      );
      await app.page
        .getByTestId("visualize-canvas")
        .waitFor({ timeout: 15_000 });
      await app.page
        .locator('[data-testid="visualize-root"][data-animation-state="idle"]')
        .waitFor({ timeout: 10_000 });

      // 5. Verify zero console/page errors, graceful WM_CLOSE exit, and persisted window state
      assert.deepEqual(app.consoleErrors, []);
      assert.deepEqual(app.pageErrors, []);
      await app.closeGracefully();

      const windowStatePath = path.join(dataDir, "window-state.json");
      const savedWindowState = JSON.parse(
        await fs.readFile(windowStatePath, "utf8"),
      );
      assert.equal(typeof savedWindowState.x, "number");
      assert.equal(typeof savedWindowState.y, "number");
      assert.ok(
        typeof savedWindowState.width === "number" &&
          savedWindowState.width >= 1280,
        `Expected persisted width >= 1280, got ${savedWindowState.width}`,
      );
      assert.ok(
        typeof savedWindowState.height === "number" &&
          savedWindowState.height >= 720,
        `Expected persisted height >= 720, got ${savedWindowState.height}`,
      );
      assert.equal(typeof savedWindowState.maximized, "boolean");
    } catch (err) {
      await app.browser.close().catch(() => {});
      try {
        app.child.kill();
      } catch {
        // ignore
      }
      throw err;
    }

    return JSON.stringify(
      {
        verdict: "PASS",
        installer: path.basename(installer),
        configId,
        loadedFontFamilies: loadedFamilies,
        verifiedFlows: [
          "fresh_nsis_install",
          "bundled_resources_and_worker_analysis",
          "bundled_fonts_loaded",
          "offline_local_config_simulation",
          "inline_edit_and_sidecar_save",
          "real_4k_png_and_mp4_export_with_ffprobe_metadata",
          "local_rotating_log_and_single_instance_gsr_handoff",
          "window_state_persisted_on_wm_close",
          "zero_console_and_page_errors",
          "wm_close_exit_0_zero_stray_processes",
        ],
      },
      null,
      2,
    );
  } finally {
    await uninstallBestEffort(installRoot, testRoot);
  }
}

const resultFile = process.argv[2] === "--result-file" ? process.argv[3] : null;
try {
  const report = await main();
  if (resultFile) await fs.writeFile(resultFile, report);
  else console.log(report);
} catch (error) {
  if (!resultFile) throw error;
  await fs.writeFile(resultFile, error.stack ?? String(error));
  process.exitCode = 1;
}
