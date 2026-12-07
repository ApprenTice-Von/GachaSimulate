import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const bundledFfprobe = path.join(
  projectRoot,
  "build",
  "ffmpeg",
  "win32-x64",
  "bin",
  "ffprobe.exe",
);
const bundledFfmpegDir = path
  .join(projectRoot, "build", "ffmpeg", "win32-x64", "bin")
  .toLowerCase();

function resolveExternalFfmpeg() {
  if (process.env.GACHASIMULATE_EXTERNAL_FFMPEG) {
    return process.env.GACHASIMULATE_EXTERNAL_FFMPEG;
  }
  try {
    const found = execFileSync("where.exe", ["ffmpeg.exe"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const nonBundled = found.find(
      (candidate) => !candidate.toLowerCase().startsWith(bundledFfmpegDir),
    );
    if (nonBundled) return nonBundled;
  } catch {
    // Fall through to common Windows installation paths.
  }
  const candidates = [
    process.env.LOCALAPPDATA &&
      path.join(
        process.env.LOCALAPPDATA,
        "Microsoft",
        "WinGet",
        "Links",
        "ffmpeg.exe",
      ),
    "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
    process.env.USERPROFILE &&
      path.join(
        process.env.USERPROFILE,
        "miniforge3",
        "Library",
        "bin",
        "ffmpeg.exe",
      ),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "External FFmpeg decoder not found on PATH or standard locations; set GACHASIMULATE_EXTERNAL_FFMPEG.",
  );
}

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

function runPwsh(script, extraEnv = undefined) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return execFileSync("pwsh", ["-NoProfile", "-EncodedCommand", encoded], {
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    windowsHide: true,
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
 * Automates the real Windows Vista+ IFileDialog ("选择导出目录" / "选择 GSR 结果文件")
 * owned by `pid` using Win32 WM_SETTEXT + WM_COMMAND(IDOK).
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
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  const uint WM_SETTEXT = 0x000C;
  const uint BM_CLICK = 0x00F5;
  const uint WM_COMMAND = 0x0111;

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
      // Fallback: find the last visible Edit inside ComboBox (1148)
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

function checkNoPreexistingInstall() {
  runPwsh(`
$p = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
if (Test-Path $p) {
  $hit = Get-ChildItem $p -ErrorAction SilentlyContinue | Where-Object {
    $pr = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    ($_.PSChildName -eq 'GachaSimulate') -or ($pr -and $pr.PSObject.Properties['DisplayName'] -and $pr.DisplayName -eq 'GachaSimulate')
  }
  if ($hit) { throw 'Existing HKCU GachaSimulate install detected; refusing to overwrite.' }
}
`);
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

function meanRgbDiff(a, b) {
  assert.equal(a.length, b.length);
  let totalDiff = 0;
  let channels = 0;
  for (let i = 0; i < a.length; i += 4) {
    totalDiff += Math.abs(a[i] - b[i]);
    totalDiff += Math.abs(a[i + 1] - b[i + 1]);
    totalDiff += Math.abs(a[i + 2] - b[i + 2]);
    channels += 3;
  }
  return totalDiff / channels;
}

function comparePngAndMp4TerminalFrames(pngPath, mp4Path) {
  // Decode PNG and MP4 terminal frames 57, 58, and 59 to 960x540 RGBA thumbnails.
  const externalFfmpeg = resolveExternalFfmpeg();
  const decodeThumb = (args) =>
    execFileSync(externalFfmpeg, args, { maxBuffer: 64 * 1024 * 1024 });
  const pngRgba = decodeThumb([
    "-v",
    "error",
    "-i",
    pngPath,
    "-vf",
    "scale=960:540",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "pipe:1",
  ]);
  const terminalThree = decodeThumb([
    "-v",
    "error",
    "-i",
    mp4Path,
    "-vf",
    "select=between(n\\,57\\,59),scale=960:540",
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "pipe:1",
  ]);
  const frameBytes = 960 * 540 * 4;
  assert.equal(pngRgba.length, frameBytes);
  assert.equal(terminalThree.length, frameBytes * 3);
  const f57 = terminalThree.subarray(0, frameBytes);
  const f58 = terminalThree.subarray(frameBytes, frameBytes * 2);
  const f59 = terminalThree.subarray(frameBytes * 2, frameBytes * 3);

  const diff57 = meanRgbDiff(pngRgba, f57);
  const diff58 = meanRgbDiff(pngRgba, f58);
  const diff59 = meanRgbDiff(pngRgba, f59);
  const diff57_58 = meanRgbDiff(f57, f58);
  const diff57_59 = meanRgbDiff(f57, f59);
  assert.ok(
    diff57 < 3.0 && diff58 < 3.0 && diff59 < 3.0,
    `H.264 terminal frames diverged from PNG: f57=${diff57.toFixed(3)}, f58=${diff58.toFixed(3)}, f59=${diff59.toFixed(3)}`,
  );
  assert.ok(
    diff57_58 < 1.0 && diff57_59 < 1.0,
    `H.264 terminal frames 57..59 not static: d57_58=${diff57_58.toFixed(3)}, d57_59=${diff57_59.toFixed(3)}`,
  );
  return Number(diff57.toFixed(3));
}

function exchangeWebView2MachinePolicy(appExe, settings) {
  return JSON.parse(
    runPwsh(
      String.raw`
$ErrorActionPreference = 'Stop'
$Root = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2'
$Name = $env:GS_WEBVIEW2_APP
$Settings = ConvertFrom-Json -InputObject $env:GS_WEBVIEW2_POLICY -AsHashtable
$Previous = @{}
foreach ($Setting in $Settings.Keys) {
  $Key = Get-Item -LiteralPath (Join-Path $Root $Setting) -ErrorAction SilentlyContinue
  $Previous[$Setting] = if ($Key -and $Key.GetValueNames() -contains $Name) {
    @{
      kind = $Key.GetValueKind($Name).ToString()
      value = $Key.GetValue($Name, $null, 'DoNotExpandEnvironmentNames')
    }
  }
}

function Set-PolicyValues($Values) {
  foreach ($Setting in $Values.Keys) {
    $Path = Join-Path $Root $Setting
    $Entry = $Values[$Setting]
    if ($null -eq $Entry) {
      $Key = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
      if ($Key -and $Key.GetValueNames() -contains $Name) {
        Remove-ItemProperty -LiteralPath $Path -Name $Name
      }
    } else {
      if (-not (Test-Path -LiteralPath $Path)) {
        New-Item -Path $Path -Force | Out-Null
      }
      New-ItemProperty -LiteralPath $Path -Name $Name -PropertyType $Entry.kind -Value $Entry.value -Force | Out-Null
    }
  }
}

try { Set-PolicyValues $Settings }
catch { Set-PolicyValues $Previous; throw }
ConvertTo-Json -InputObject $Previous -Depth 4 -Compress
`,
      {
        GS_WEBVIEW2_APP: path.basename(appExe),
        GS_WEBVIEW2_POLICY: JSON.stringify(settings),
      },
    ).toString(),
  );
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
  webview2Runtime,
  webview2Profile,
}) {
  const port = await findFreePort();
  const isolatedPath = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
  const browserArguments = `--remote-debugging-port=${port}`;
  const useMachinePolicy =
    process.env.GACHASIMULATE_WEBVIEW2_MACHINE_POLICY === "1";
  // WebView2 150+ ignores WEBVIEW2_* environment overrides for elevated hosts.
  const previousPolicy = useMachinePolicy
    ? exchangeWebView2MachinePolicy(appExe, {
        AdditionalBrowserArguments: { kind: "String", value: browserArguments },
        UserDataFolder: { kind: "String", value: webview2Profile },
      })
    : null;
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
      `${error.message}\n${webview2Runtime}, ${appState}, machine policy=${useMachinePolicy}\nApp data: ${dataDir}\nWebView2 profile: ${webview2Profile}\nApp stderr: ${stderr.trim() || "(empty)"}`,
    );
  } finally {
    if (previousPolicy) exchangeWebView2MachinePolicy(appExe, previousPolicy);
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

async function writeSameIdLocalConfig(localRoot, id) {
  const dir = path.join(localRoot, id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "manifest.yaml"),
    [
      `id: ${id}`,
      `name: 本地同名校验配置`,
      `description: 用于核对同 ID 官方与本地共存、切换统计物品与大整数精确读数`,
      `terminations:`,
      `  - file: fast.yaml`,
      `    name: 快速确定性校验`,
      `  - file: slow.yaml`,
      `    name: 长任务取消校验`,
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "config.yaml"),
    [
      `schema_version: 2`,
      `items:`,
      `  - item_a: 物品A`,
      `  - item_b: 物品B`,
      `pools:`,
      `  - main:`,
      `      - probability: 1`,
      `        actions:`,
      `          - item_a += 777`,
      `          - item_b += 3002399751580331`,
      `initial:`,
      `  - item_a = 0`,
      `  - item_b = 0`,
      `every_draw: []`,
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "fast.yaml"),
    [
      `retained_items: []`,
      `termination_rule:`,
      `  condition:`,
      `    check: item_a >= 777`,
      `    actions: terminate done`,
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "slow.yaml"),
    [
      `retained_items: []`,
      `termination_rule:`,
      `  condition:`,
      `    check: item_a >= 155400`,
      `    actions: terminate done`,
      "",
    ].join("\n"),
    "utf8",
  );
}

async function main(packageOnly) {
  checkNoPreexistingInstall();
  const pkg = JSON.parse(
    await fs.readFile(path.join(projectRoot, "package.json"), "utf8"),
  );
  const installer = path.join(
    projectRoot,
    "target",
    "release",
    "bundle",
    "nsis",
    `GachaSimulate_${pkg.version}_x64-setup.exe`,
  );
  await fs.access(installer);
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
  const uninstallExe = path.join(installRoot, "uninstall.exe");

  try {
    // 1. Fresh silent NSIS install
    runPwsh(
      `
$p = Start-Process -FilePath $env:GS_INSTALLER -ArgumentList ('/S /D=' + $env:GS_INSTALL_ROOT) -WindowStyle Hidden -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "NSIS silent install failed with exit code $($p.ExitCode)" }
exit 0
`,
      { GS_INSTALLER: installer, GS_INSTALL_ROOT: installRoot },
    );
    execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-File",
        path.join(projectRoot, "scripts", "check_tauri_windows_package.ps1"),
        "-InstallRoot",
        installRoot,
      ],
      { windowsHide: true },
    );
    if (packageOnly) {
      return `PASS: ${path.basename(installer)} installed with the expected executables, FFmpeg and license materials. The installed worker preserved the exact analysis total.`;
    }
    const webview2Runtime = execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-File",
        path.join(projectRoot, "scripts", "ensure_webview2_runtime.ps1"),
      ],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    await fs.mkdir(exportDir);

    const launchOptions = {
      appExe,
      dataDir,
      workerExe,
      ffmpegExe,
      webview2Runtime,
      webview2Profile: path.join(testRoot, "webview2"),
    };

    // 2. First launch: fonts, zero CSP/console errors, live HTTPS refresh + install, root lock
    const first = await launchInstalledApp(launchOptions);
    let officialId = "";
    let loadedFamilies = [];
    try {
      const fontsLoaded = await first.page.evaluate(async () => {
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
          loadedFamilies.includes("SourceHanSansSC"),
        `Expected bundled fonts loaded, got: ${JSON.stringify(fontsLoaded)}`,
      );

      // Live HTTPS refresh & install official package
      await first.page.getByTestId("nav-config-repository").click();
      await first.page
        .locator(
          '[data-testid="repository-refresh-status"][data-status="refreshed"]',
        )
        .waitFor({ timeout: 30_000 });
      const firstCard = first.page.getByTestId("repository-card").first();
      officialId = (
        await firstCard.getByTestId("repository-card-id").innerText()
      ).trim();
      assert.ok(officialId.length > 0);
      await firstCard.getByTestId("repository-install-button").click();
      await first.page
        .locator('[data-testid="repository-card"][data-status="installed"]')
        .first()
        .waitFor({ timeout: 30_000 });

      // Second instance targeting same dataDir must exit non-zero (root lock)
      const secondInstance = spawn(appExe, [], {
        env: { ...process.env, GACHASIMULATE_DATA_DIR: dataDir },
        stdio: "ignore",
      });
      const secondExit = await Promise.race([
        new Promise((resolve) =>
          secondInstance.once("exit", (code, signal) =>
            resolve({ code, signal }),
          ),
        ),
        new Promise((_, reject) =>
          setTimeout(() => {
            secondInstance.kill();
            reject(new Error("Second instance did not fail root lock"));
          }, 10_000),
        ),
      ]);
      assert.ok(
        typeof secondExit.code === "number" && secondExit.code !== 0,
        `Second instance must exit non-zero, got ${JSON.stringify(secondExit)}`,
      );

      assert.deepEqual(first.consoleErrors, []);
      assert.deepEqual(first.pageErrors, []);
      await first.closeGracefully();
    } catch (err) {
      await first.browser.close().catch(() => {});
      try {
        first.child.kill();
      } catch {
        // ignore
      }
      throw err;
    }

    // 3. Configure distinguishable same-ID local config & restart installed app
    await writeSameIdLocalConfig(localConfigsRoot, officialId);
    await fs.writeFile(
      path.join(dataDir, "configs", "local-config.json"),
      JSON.stringify({ localDirectory: localConfigsRoot }),
      "utf8",
    );

    const second = await launchInstalledApp(launchOptions);
    let editedGsrPath = "";
    let h264MeanDiff = 0;
    try {
      const configSelect = second.page.getByTestId("simulation-config-select");
      await configSelect.waitFor({ timeout: 10_000 });
      const optionValues = await configSelect
        .locator("option")
        .evaluateAll((opts) => opts.map((o) => o.value));
      assert.ok(optionValues.includes(`installed:${officialId}`));
      assert.ok(optionValues.includes(`local:${officialId}`));

      const runsInput = second.page.getByTestId("simulation-runs-input");
      const startButton = second.page.getByTestId("simulation-start-button");
      const statusBadge = second.page.getByTestId("simulation-status-badge");
      const resultsDir = path.join(dataDir, "results");

      const waitForNewCompletedResult = async (previousCount) => {
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          const entries = (await fs.readdir(resultsDir).catch(() => [])).filter(
            (name) => name.endsWith(".gsr"),
          );
          const status = await statusBadge.getAttribute("data-status");
          if (entries.length > previousCount && status === "completed") {
            return entries.sort();
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error("Timed out waiting for completed GSR");
      };

      // 3a. Run official installed config (200 runs -> multi-point CDF!)
      await configSelect.selectOption(`installed:${officialId}`);
      await runsInput.fill("200");
      await startButton.click();
      const afterOfficial = await waitForNewCompletedResult(0);
      editedGsrPath = path.join(
        resultsDir,
        afterOfficial[afterOfficial.length - 1],
      );

      await second.page.getByTestId("simulation-view-result-button").click();
      await second.page
        .getByTestId("visualize-canvas")
        .waitFor({ timeout: 15_000 });

      // Wait for animation to reach idle terminal state
      await second.page
        .locator('[data-testid="visualize-root"][data-animation-state="idle"]')
        .waitFor({ timeout: 10_000 });

      // 3b. Inline edit all 6 fields -> explicit save on finish edit -> verify sidecar
      await second.page.getByTestId("visualize-edit-button").click();
      const titleInput = second.page.getByTestId("visualize-field-title");
      await titleInput.waitFor({ timeout: 5_000 });
      await titleInput.fill("阶段三真实安装包中文标题验收与单行布局核对");
      await second.page
        .getByTestId("visualize-field-subtitle")
        .fill("Canvas 2D + WebView2 SharedBuffer + 随包 FFmpeg");
      await second.page
        .getByTestId("visualize-field-target")
        .fill("验证编辑保存与 PNG/MP4 导出");
      await second.page
        .getByTestId("visualize-field-result-item-name")
        .fill("抽卡次数");
      await second.page
        .getByTestId("visualize-field-result-item-unit")
        .fill("抽");
      await second.page
        .getByTestId("visualize-field-note")
        .fill("原位编辑保存并重开恢复验收说明。");
      const sidecarPath = editedGsrPath.replace(/\.gsr$/i, ".visualize.json");
      assert.ok(
        !existsSync(sidecarPath),
        "Sidecar must not be written before explicit Save / 完成编辑",
      );
      if (captureDir) {
        await second.page.screenshot({
          path: path.join(captureDir, "installed-edit.png"),
        });
      }
      await second.page.getByTestId("visualize-finish-edit-button").click();
      await second.page
        .getByTestId("visualize-export-button")
        .waitFor({ timeout: 10_000 });

      // Verify sidecar file persisted on disk
      const savedSidecar = JSON.parse(await fs.readFile(sidecarPath, "utf8"));
      assert.equal(
        savedSidecar.title,
        "阶段三真实安装包中文标题验收与单行布局核对",
      );
      assert.equal(savedSidecar.result_item_unit, "抽");

      if (captureDir) {
        await second.page.screenshot({
          path: path.join(captureDir, "installed-visualize.png"),
        });
      }

      // 3c. Check Chart Preview & return
      await second.page.getByTestId("visualize-view-preview").click();
      await second.page
        .getByTestId("cdf-preview-canvas")
        .waitFor({ timeout: 10_000 });
      if (captureDir) {
        await second.page.screenshot({
          path: path.join(captureDir, "installed-preview.png"),
        });
      }
      await second.page.getByTestId("visualize-view-scene").click();
      await second.page
        .getByTestId("visualize-canvas")
        .waitFor({ timeout: 10_000 });

      // 3d. Export 1: PNG-only
      const runExport = async ({ baseName, formats, expectOverwrite }) => {
        await second.page.getByTestId("visualize-export-button").click();
        const nameInput = second.page.getByTestId("export-base-name-input");
        await nameInput.waitFor({ timeout: 5_000 });
        const mp4Box = second.page.getByTestId("export-format-mp4");
        const pngBox = second.page.getByTestId("export-format-png");
        if ((await mp4Box.isChecked()) !== formats.includes("mp4"))
          await mp4Box.click();
        if ((await pngBox.isChecked()) !== formats.includes("png"))
          await pngBox.click();
        await nameInput.fill(baseName);

        const dlgPromise = driveNativeFileDialogAsync(
          second.child.pid,
          "选择导出目录",
          exportDir,
        );
        await second.page.getByTestId("export-choose-directory-button").click();
        await dlgPromise;

        if (expectOverwrite) {
          await second.page
            .locator(
              '[data-testid="export-overlay"][data-phase="confirming_overwrite"]',
            )
            .waitFor({ timeout: 10_000 });
          return;
        }

        // Wait for export completion notice
        await second.page
          .locator('[data-testid="export-notice"][data-kind="success"]')
          .waitFor({ timeout: 45_000 });
        await second.page.getByTestId("export-notice-dismiss").click();
      };

      await runExport({ baseName: "single-png", formats: ["png"] });
      const singlePngPath = path.join(exportDir, "single-png.png");
      const singlePngBytes = await fs.readFile(singlePngPath);
      assertPngDimensions(singlePngBytes, 3840, 2160);
      if (captureDir) {
        await fs.copyFile(
          singlePngPath,
          path.join(captureDir, "exported-4k.png"),
        );
      }

      // 3e. Export 2: MP4-only
      await runExport({ baseName: "single-mp4", formats: ["mp4"] });
      const singleMp4Path = path.join(exportDir, "single-mp4.mp4");
      probeMp4(singleMp4Path);

      // 3f. Export 3: Overwrite check + cancel preserves original file
      await runExport({
        baseName: "single-png",
        formats: ["png"],
        expectOverwrite: true,
      });
      await second.page.getByTestId("export-overwrite-back-button").click();
      await second.page.getByTestId("export-cancel-button").click();
      await second.page
        .getByTestId("export-overlay")
        .waitFor({ state: "detached", timeout: 5_000 });
      assert.ok(
        (await fs.readFile(singlePngPath)).equals(singlePngBytes),
        "Cancelled overwrite altered existing PNG",
      );

      // 3g2. Export 5: Cancel a RUNNING MP4 export -> zero output & zero temp files
      const startExportWithDialog = async ({ baseName, formats }) => {
        await second.page.getByTestId("visualize-export-button").click();
        const nameInput = second.page.getByTestId("export-base-name-input");
        await nameInput.waitFor({ timeout: 5_000 });
        const mp4Box = second.page.getByTestId("export-format-mp4");
        const pngBox = second.page.getByTestId("export-format-png");
        if ((await mp4Box.isChecked()) !== formats.includes("mp4"))
          await mp4Box.click();
        if ((await pngBox.isChecked()) !== formats.includes("png"))
          await pngBox.click();
        await nameInput.fill(baseName);
        const dlgPromise = driveNativeFileDialogAsync(
          second.child.pid,
          "选择导出目录",
          exportDir,
        );
        await second.page.getByTestId("export-choose-directory-button").click();
        await dlgPromise;
        await second.page
          .locator('[data-testid="export-overlay"][data-phase="started"]')
          .waitFor({ timeout: 15_000 });
      };

      await startExportWithDialog({
        baseName: "cancel-running",
        formats: ["mp4"],
      });
      await second.page.getByTestId("export-running-cancel-button").click();
      await second.page.getByTestId("export-cancel-confirm-button").click();
      await second.page
        .locator('[data-testid="export-notice"][data-kind="cancelled"]')
        .waitFor({ timeout: 30_000 });
      await second.page.getByTestId("export-notice-dismiss").click();
      assert.ok(
        !existsSync(path.join(exportDir, "cancel-running.mp4")),
        "Cancelled running MP4 export should not publish target file",
      );

      // 3g3. Export 6: Real partial success (dual export: PNG commits while MP4 target appears before commit)
      await startExportWithDialog({
        baseName: "partial-case",
        formats: ["mp4", "png"],
      });
      const partialSentinelPath = path.join(exportDir, "partial-case.mp4");
      const partialSentinel = Buffer.from("sentinel-blocks-mp4-commit");
      await fs.writeFile(partialSentinelPath, partialSentinel);
      const partialNotice = second.page.locator(
        '[data-testid="export-notice"][data-kind="error"]',
      );
      await partialNotice.waitFor({ timeout: 45_000 });
      assert.equal(
        await partialNotice.getAttribute("data-saved-formats"),
        "png",
      );
      assert.equal(
        await partialNotice.getAttribute("data-failed-formats"),
        "mp4",
      );
      await second.page.getByTestId("export-notice-dismiss").click();
      const partialPngBytes = await fs.readFile(
        path.join(exportDir, "partial-case.png"),
      );
      assertPngDimensions(partialPngBytes, 3840, 2160);
      assert.ok(
        (await fs.readFile(partialSentinelPath)).equals(partialSentinel),
        "Partial success must not overwrite unexpected MP4 file",
      );

      // 3g4. Export 6: Dual-format (MP4 + PNG) with visualization page unmount after acceptance
      await startExportWithDialog({
        baseName: "unmount-export",
        formats: ["mp4", "png"],
      });
      await second.page.evaluate(() => {
        const bg = document.querySelector('[data-testid="export-background"]');
        if (bg) bg.removeAttribute("inert");
        const navBtn = document.querySelector('[data-testid="nav-simulation"]');
        if (!(navBtn instanceof HTMLElement)) {
          throw new Error("Simulation nav button not found");
        }
        navBtn.click();
      });
      await second.page
        .getByTestId("visualize-canvas")
        .waitFor({ state: "detached", timeout: 5_000 });
      await second.page
        .locator('[data-testid="export-notice"][data-kind="success"]')
        .waitFor({ timeout: 45_000 });
      await second.page.getByTestId("export-notice-dismiss").click();
      const unmountPngPath = path.join(exportDir, "unmount-export.png");
      const unmountMp4Path = path.join(exportDir, "unmount-export.mp4");
      const unmountPngBytes = await fs.readFile(unmountPngPath);
      assertPngDimensions(unmountPngBytes, 3840, 2160);
      probeMp4(unmountMp4Path);
      // Visual check of H.264 terminal frames 57, 58, 59 against exported PNG
      h264MeanDiff = comparePngAndMp4TerminalFrames(
        unmountPngPath,
        unmountMp4Path,
      );

      const exportFiles = await fs.readdir(exportDir);
      assert.ok(
        !exportFiles.some(
          (f) => f.includes(".partial.") || f.includes(".backup."),
        ),
        `Leftover temp export files: ${exportFiles}`,
      );

      // 3h. Run same-ID local config item_b (3 runs -> 9007199254740993 exact in Chart Preview!)
      await second.page.getByTestId("nav-simulation").click();
      await configSelect.selectOption(`local:${officialId}`);
      await second.page
        .locator('[data-testid="simulation-item"][data-item-id="item_b"]')
        .click();
      await runsInput.fill("3");
      await startButton.click();
      await waitForNewCompletedResult(afterOfficial.length);
      await second.page.getByTestId("simulation-view-result-button").click();
      await second.page
        .getByTestId("visualize-canvas")
        .waitFor({ timeout: 15_000 });
      await second.page.getByTestId("visualize-view-preview").click();
      await second.page
        .getByTestId("preview-total-result")
        .waitFor({ timeout: 10_000 });
      assert.equal(
        (
          await second.page.getByTestId("preview-total-result").innerText()
        ).trim(),
        "9007199254740993",
      );

      // 3i. Mid-run simulation cancel -> zero new/temp files in results dir
      await second.page.getByTestId("nav-simulation").click();
      const termSelect = second.page.getByTestId(
        "simulation-termination-select",
      );
      await termSelect.selectOption("slow.yaml");
      await second.page
        .locator('[data-testid="simulation-item"][data-item-id="item_a"]')
        .click();
      await runsInput.fill("50000000");
      const beforeCancelFiles = (await fs.readdir(resultsDir)).sort();
      await startButton.click();
      await second.page
        .locator(
          '[data-testid="simulation-status-badge"][data-status="running"]',
        )
        .waitFor({ timeout: 15_000 });
      await second.page.getByTestId("simulation-cancel-button").click();
      await second.page
        .locator(
          '[data-testid="simulation-status-badge"][data-status="cancelled"]',
        )
        .waitFor({ timeout: 15_000 });
      assert.deepEqual(
        (await fs.readdir(resultsDir)).sort(),
        beforeCancelFiles,
      );

      assert.deepEqual(second.consoleErrors, []);
      assert.deepEqual(second.pageErrors, []);
      await second.closeGracefully();
    } catch (err) {
      await second.browser.close().catch(() => {});
      try {
        second.child.kill();
      } catch {
        // ignore
      }
      throw err;
    }

    // 4. Third launch: reopen the edited GSR via native file dialog and verify persisted DisplayConfig!
    const third = await launchInstalledApp(launchOptions);
    try {
      await third.page.getByTestId("nav-result-visualize").click();
      const openDlg = driveNativeFileDialogAsync(
        third.child.pid,
        "选择 GSR 结果文件",
        editedGsrPath,
      );
      await third.page.getByTestId("result-select-gsr-button").click();
      await openDlg;

      await third.page
        .getByTestId("visualize-canvas")
        .waitFor({ timeout: 15_000 });
      await third.page.getByTestId("visualize-edit-button").click();
      const restoredTitle = await third.page
        .getByTestId("visualize-field-title")
        .inputValue();
      const restoredUnit = await third.page
        .getByTestId("visualize-field-result-item-unit")
        .inputValue();
      assert.equal(restoredTitle, "阶段三真实安装包中文标题验收与单行布局核对");
      assert.equal(restoredUnit, "抽");

      assert.deepEqual(third.consoleErrors, []);
      assert.deepEqual(third.pageErrors, []);
      await third.closeGracefully();
    } catch (err) {
      await third.browser.close().catch(() => {});
      try {
        third.child.kill();
      } catch {
        // ignore
      }
      throw err;
    }

    return JSON.stringify(
      {
        verdict: "PASS",
        installer: path.basename(installer),
        webview2Runtime,
        officialId,
        loadedFontFamilies: loadedFamilies,
        h264Frame57MeanChannelDiff: h264MeanDiff,
        verifiedFlows: [
          "fresh_nsis_install",
          "bundled_resources_and_worker_analysis",
          "bundled_fonts_loaded",
          "zero_csp_ipc_errors",
          "live_https_refresh_and_install",
          "second_instance_root_lock_conflict",
          "same_id_official_and_local_runs",
          "canvas_2d_visualization_and_chart_preview",
          "inline_edit_atomic_save_and_reopen_after_restart",
          "real_4k_png_only_export",
          "real_4k_mp4_only_export_shared_buffer_and_bundled_ffmpeg",
          "overwrite_prompt_and_cancel_cleanup",
          "running_mp4_export_cancel_zero_residual_files",
          "dual_export_partial_success_png_saved_mp4_conflict",
          "real_4k_dual_format_export_after_unmount_and_h264_visual_check",
          "result_item_switch_to_9007199254740993_exact_preview",
          "mid_run_cancel_zero_residual_files",
          "wm_close_exit_0_zero_stray_workers_or_ffmpeg",
        ],
      },
      null,
      2,
    );
  } finally {
    try {
      await fs.access(uninstallExe);
      execFileSync(uninstallExe, ["/S"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 300));
    await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
  }
}

const resultFile = process.argv[2] === "--result-file" ? process.argv[3] : null;
try {
  const report = await main(process.argv.includes("--package-only"));
  if (resultFile) await fs.writeFile(resultFile, report);
  else console.log(report);
} catch (error) {
  if (!resultFile) throw error;
  await fs.writeFile(resultFile, error.stack ?? String(error));
  process.exitCode = 1;
}
