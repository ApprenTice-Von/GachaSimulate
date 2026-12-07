param([switch]$InstallIfMissing)

$ErrorActionPreference = 'Stop'

function Get-WebView2RuntimeVersion {
  $ClientId = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  $Keys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$ClientId",
    "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$ClientId"
  )
  foreach ($Key in $Keys) {
    $Value = Get-ItemPropertyValue -LiteralPath $Key -Name pv -ErrorAction SilentlyContinue
    $Version = $null
    if ([version]::TryParse($Value, [ref]$Version) -and $Version -gt [version]'0.0.0.0') {
      return $Version.ToString()
    }
  }
}

$Version = Get-WebView2RuntimeVersion
if (-not $Version -and $InstallIfMissing) {
  Write-Host 'WebView2 Runtime is missing. Installing the x64 Evergreen Runtime.'
  $Installer = Join-Path ([IO.Path]::GetTempPath()) "webview2-$([guid]::NewGuid()).exe"
  try {
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/?linkid=2124701' -OutFile $Installer -MaximumRetryCount 2 -RetryIntervalSec 5
    $Process = Start-Process -FilePath $Installer -ArgumentList '/silent', '/install' -WindowStyle Hidden -Wait -PassThru
    if ($Process.ExitCode -ne 0) {
      throw "WebView2 Runtime installer exited with code $($Process.ExitCode)."
    }
  } finally {
    Remove-Item -LiteralPath $Installer -Force -ErrorAction SilentlyContinue
  }
  $Version = Get-WebView2RuntimeVersion
}

if (-not $Version) { throw 'WebView2 Evergreen Runtime is not registered for this machine or user.' }
Write-Output "WebView2 Runtime $Version"
