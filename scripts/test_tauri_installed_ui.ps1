param([switch]$ShowWindows)

$ErrorActionPreference = 'Stop'
$Entry = Join-Path $PSScriptRoot 'verify_tauri_installed_workbench.mjs'
if ($ShowWindows) {
  & node $Entry
  exit $LASTEXITCODE
}

Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class InstalledUiDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int size;
    public string reserved, desktop, title;
    public int x, y, width, height, charsX, charsY, fill, flags;
    public short show, reservedBytes;
    public IntPtr reservedData, stdin, stdout, stderr;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo {
    public IntPtr process, thread;
    public int processId, threadId;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode,
    uint flags, uint access, IntPtr security);

  [DllImport("user32.dll")]
  static extern bool CloseDesktop(IntPtr desktop);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string app, StringBuilder commandLine,
    IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, uint flags,
    IntPtr environment, string currentDirectory, ref StartupInfo startup,
    out ProcessInfo process);

  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint timeout);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr handle, out int exitCode);

  public static int Run(string node, string script, string resultFile) {
    const uint DesktopCreateWindow = 0x0002;
    const uint CreateNoWindow = 0x08000000;
    const uint Infinite = 0xffffffff;
    string name = "GachaSimulateTest-" + Guid.NewGuid().ToString("N");
    IntPtr desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0,
      DesktopCreateWindow, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new Win32Exception();
    try {
      var startup = new StartupInfo { size = Marshal.SizeOf<StartupInfo>(), desktop = name };
      var args = new StringBuilder($"\"{node}\" \"{script}\" --result-file \"{resultFile}\"");
      if (!CreateProcess(node, args, IntPtr.Zero, IntPtr.Zero, false, CreateNoWindow,
          IntPtr.Zero, null, ref startup, out ProcessInfo child)) {
        throw new Win32Exception();
      }
      CloseHandle(child.thread);
      try {
        if (WaitForSingleObject(child.process, Infinite) != 0 ||
            !GetExitCodeProcess(child.process, out int exitCode)) {
          throw new Win32Exception();
        }
        return exitCode;
      } finally {
        CloseHandle(child.process);
      }
    } finally {
      CloseDesktop(desktop);
    }
  }
}
'@

$ResultFile = New-TemporaryFile
try {
  $Code = [InstalledUiDesktop]::Run((Get-Command node.exe).Source, $Entry, $ResultFile.FullName)
  if ($ResultFile.Length -eq 0) { $ResultFile.Refresh() }
  if ($ResultFile.Length -eq 0) { throw "Installed UI test exited with code $Code without a report." }
  Get-Content -LiteralPath $ResultFile.FullName -Raw -Encoding UTF8
  exit $Code
} finally {
  Remove-Item -LiteralPath $ResultFile.FullName -Force
}
