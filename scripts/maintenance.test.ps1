$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Read-TestFunction([string]$Script, [string]$Name) {
  $Ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $Script), [ref]$null, [ref]$null)
  $Definition = $Ast.Find({ param($Node) $Node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $Node.Name -eq $Name }, $true)
  if (-not $Definition) { throw "Missing function $Name in $Script." }
  return $Definition.Extent.Text
}

$IsolatedFunction = Read-TestFunction 'build_ffmpeg_win.ps1' 'Assert-IsolatedExecution'
& {
  param($Definition)
  Invoke-Expression $Definition
  function New-Item {}
  function Copy-Item {}
  function Push-Location {}
  function Pop-Location {}
  function Test-Path { return $false }
  function Invoke-CheckedNative {
    param($Executable, $Arguments, $Description)
    $Program = [IO.Path]::GetFileNameWithoutExtension($Executable)
    return "$Program version $ReportedVersion custom-build"
  }
  $ReportedVersion = '12.34.5-test'
  Assert-IsolatedExecution -BinPath 'D:\maintenance-test\bin' -Version '12.34.5'
  $ReportedVersion = '12.34.6'
  $Rejected = $false
  try { Assert-IsolatedExecution -BinPath 'D:\maintenance-test\bin' -Version '12.34.5' } catch { $Rejected = $true }
  if (-not $Rejected) { throw 'Unexpected FFmpeg version was accepted.' }
  Write-Output 'PASS FFmpeg version follows the supplied source identity'
} $IsolatedFunction

$SetupSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'setup_ffmpeg_win.ps1') -Raw
$LockText = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'ffmpeg_windows_source_lock.json') -Raw
foreach ($Scenario in @('acquire-failed', 'build-failed', 'success', 'updated-lock')) {
  & {
    param($Scenario, $Source, $LockText)
    $SetupLock = $LockText | ConvertFrom-Json
    if ($Scenario -eq 'updated-lock') {
      $SetupLock.ffmpeg.archive_name = 'fixture-ffmpeg-source.tar.xz'
      $SetupLock.zlib.archive_name = 'fixture-zlib-source.tar.xz'
      $LockText = $SetupLock | ConvertTo-Json
    }
    $script:Calls = @()
    function Join-Path {
      param($Path, $ChildPath)
      if ($ChildPath -eq 'acquire_ffmpeg_sources.ps1') { return 'Invoke-TestAcquire' }
      if ($ChildPath -eq 'build_ffmpeg_win.ps1') { return 'Invoke-TestBuild' }
      if (-not $Path) { $Path = 'D:\maintenance-test\scripts' }
      return Microsoft.PowerShell.Management\Join-Path $Path $ChildPath
    }
    function Get-Content { return $LockText }
    function Invoke-TestAcquire {
      $script:Calls += 'acquire'
      if ($Scenario -eq 'acquire-failed') { throw 'injected acquire failure' }
    }
    function Invoke-TestBuild {
      param($X264Source, $FfmpegArchive, $ZlibArchive)
      $script:Calls += 'build'
      if ([IO.Path]::GetFileName($FfmpegArchive) -ne $SetupLock.ffmpeg.archive_name -or
          [IO.Path]::GetFileName($ZlibArchive) -ne $SetupLock.zlib.archive_name -or
          [IO.Path]::GetFileName($X264Source) -ne 'x264') {
        throw 'Setup did not pass the source paths selected by the lock.'
      }
      if ($Scenario -eq 'build-failed') { throw 'injected build failure' }
    }
    $Failure = $null
    try { Invoke-Expression $Source } catch { $Failure = $_ }
    $Expected = if ($Scenario -eq 'acquire-failed') { 'acquire' } else { 'acquire,build' }
    if (($script:Calls -join ',') -ne $Expected) { throw "Unexpected setup calls '$($script:Calls -join ',')' for $Scenario; failure: $Failure" }
    if (($null -eq $Failure) -ne ($Scenario -in @('success', 'updated-lock'))) { throw "Setup did not propagate failure: $Failure" }
    Write-Output "PASS FFmpeg setup: $Scenario"
  } $Scenario $SetupSource $LockText
}
