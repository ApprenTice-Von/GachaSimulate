param([Parameter(Mandatory)][string]$InstallRoot)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Join-Path $PSScriptRoot '..'
$FfmpegRoot = Join-Path $ProjectRoot 'build/ffmpeg/win32-x64'
$SourceFfmpeg = Join-Path $FfmpegRoot 'bin/ffmpeg.exe'
$FfmpegLock = Get-Content -LiteralPath (Join-Path $FfmpegRoot 'materials/source-lock.json') -Raw | ConvertFrom-Json
$LicensePolicy = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'application_licenses_policy.json') -Raw | ConvertFrom-Json
$AppExe = Join-Path $InstallRoot 'GachaSimulate.exe'
$WorkerExe = Join-Path $InstallRoot 'gachasimulate-worker.exe'
$FfmpegExe = Join-Path $InstallRoot 'ffmpeg/bin/ffmpeg.exe'
$LicenseDir = Join-Path $InstallRoot 'licenses'

foreach ($Artifact in @($AppExe, $WorkerExe, $FfmpegExe)) {
  if (-not (Test-Path -LiteralPath $Artifact -PathType Leaf)) {
    throw "Missing installed Tauri artifact: $Artifact"
  }
}
if ((Get-FileHash -LiteralPath $FfmpegExe -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $SourceFfmpeg -Algorithm SHA256).Hash) {
  throw "Installed FFmpeg differs from self-built source binary: $SourceFfmpeg"
}

$ExpectedLicenses = @(
  $LicensePolicy.application_files | ForEach-Object { $_.output }
  'THIRD_PARTY_LICENSES.txt'
  'THIRD_PARTY_RUST_LICENSES.txt'
)
foreach ($LicenseName in $ExpectedLicenses) {
  $LicenseFile = Join-Path $LicenseDir $LicenseName
  if (-not (Test-Path -LiteralPath $LicenseFile -PathType Leaf)) {
    throw "Missing installed application license file: $LicenseFile"
  }
  if ((Get-Item -LiteralPath $LicenseFile).Length -le 0) {
    throw "Installed application license file is empty: $LicenseFile"
  }
}

$OriginalPath = $env:Path
try {
  $env:Path = "$env:SystemRoot\System32;$env:SystemRoot"
  $FfmpegVersion = & $FfmpegExe -version 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    throw "Installed FFmpeg smoke failed with exit code $($LASTEXITCODE): $FfmpegVersion"
  }
  $ExpectedFfmpegVersion = [regex]::Escape($FfmpegLock.ffmpeg.version)
  if ($FfmpegVersion -notmatch "(?m)^ffmpeg version $ExpectedFfmpegVersion(?:[\s-]|$)") {
    throw "Installed FFmpeg reports unexpected version: $FfmpegVersion"
  }

  $LargeFixture = Join-Path $ProjectRoot 'crates/gachasimulate-engine/fixtures/large-total-9007199254740993.gsr'
  $AnalysisJson = & $WorkerExe analyze --input $LargeFixture
  if ($LASTEXITCODE -ne 0) {
    throw "Installed worker analyze failed with exit code $LASTEXITCODE"
  }
  $Analysis = $AnalysisJson | ConvertFrom-Json
  if ($Analysis.totals.result -ne '9007199254740993') {
    throw "Installed worker returned unexpected large total: $($Analysis.totals.result)"
  }
} finally {
  $env:Path = $OriginalPath
}
