import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export function runPwsh(script, extraEnv = undefined) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return execFileSync("pwsh", ["-NoProfile", "-EncodedCommand", encoded], {
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    windowsHide: true,
  });
}

export function checkNoPreexistingInstall() {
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

export async function resolveInstallerPath() {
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
  return installer;
}

export function installSilently(installer, installRoot) {
  runPwsh(
    `
$p = Start-Process -FilePath $env:GS_INSTALLER -ArgumentList ('/S /D=' + $env:GS_INSTALL_ROOT) -WindowStyle Hidden -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "NSIS silent install failed with exit code $($p.ExitCode)" }
exit 0
`,
    { GS_INSTALLER: installer, GS_INSTALL_ROOT: installRoot },
  );
}

export function checkInstalledPackage(installRoot) {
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
}

export async function uninstallBestEffort(installRoot, testRoot) {
  const uninstallExe = path.join(installRoot, "uninstall.exe");
  try {
    await fs.access(uninstallExe);
    execFileSync(uninstallExe, ["/S"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // Best-effort cleanup when uninstall executable is absent or fails.
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
}

async function main() {
  checkNoPreexistingInstall();
  const installer = await resolveInstallerPath();
  const testRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "gachasimulate-package-"),
  );
  const installRoot = path.join(testRoot, "install");
  try {
    installSilently(installer, installRoot);
    checkInstalledPackage(installRoot);
    return `PASS: ${path.basename(installer)} installed with the expected executables, FFmpeg and license materials. The installed worker preserved the exact analysis total.`;
  } finally {
    await uninstallBestEffort(installRoot, testRoot);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = await main();
  console.log(report);
}
