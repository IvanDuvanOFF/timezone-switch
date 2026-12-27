[CmdletBinding()]
param([string]$Version)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/version.ps1"
$Version = Get-ReleaseVersion -Version $Version
$root = Split-Path $PSScriptRoot
$release = Join-Path $root "dist-native/$Version"
$work = Join-Path $root ".build/smoke/$([guid]::NewGuid().ToString('N'))"
$clean = New-Item -ItemType Directory -Path "$work/app" -Force
$cache = New-Item -ItemType Directory -Path "$work/cache" -Force
$exe = Join-Path $clean.FullName 'TimezoneSwitch.exe'
Copy-Item -LiteralPath "$release/TimezoneSwitch.exe" -Destination $exe
Assert-ReleaseVersion $exe $Version
Assert-ReleaseVersion "$release/TimezoneSwitch-$Version-Setup.exe" $Version

# Only the read-only startup probe runs. Never launch the installer.
$probe = [Diagnostics.ProcessStartInfo]::new($exe, '--read-only-smoke')
$probe.UseShellExecute = $false
$probe.WorkingDirectory = $clean.FullName
$probe.Environment['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
$probe.Environment['TEMP'] = $cache.FullName
$probe.Environment['TMP'] = $cache.FullName
$probe.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $cache.FullName 'webview'
$process = [Diagnostics.Process]::Start($probe)
if (!$process.WaitForExit(60000)) { throw 'Read-only WebView2 probe timed out.' }
if ($process.ExitCode) { throw "Read-only startup failed with exit code $($process.ExitCode)." }
Write-Output "Validated $Version with a standalone EXE, isolated WebView2 cache and system-only PATH."
