[CmdletBinding()]
param(
    [string]$Filter = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Stderr {
    param([string]$Message)
    [Console]::Error.WriteLine($Message)
}

function Get-RustcHost {
    param([string[]]$RustcPrefix = @())

    $rustc = Get-Command rustc -ErrorAction SilentlyContinue
    if (-not $rustc) {
        throw 'rustc (GNU Rust) was not found on PATH'
    }

    $rustcArgs = @()
    $rustcArgs += $RustcPrefix
    $rustcArgs += '-vV'
    $output = & $rustc.Source @rustcArgs 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "rustc -vV failed with exit code $LASTEXITCODE"
    }

    $hostLine = $output |
        Where-Object { "$_" -match '^host:\s*(\S+)\s*$' } |
        Select-Object -First 1
    if (-not $hostLine) {
        throw 'rustc -vV did not report a host triple'
    }
    return [regex]::Match("$hostLine", '^host:\s*(\S+)\s*$').Groups[1].Value
}

$scriptDir = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $scriptDir)
$manifestPath = Join-Path (Join-Path $root 'src-tauri') 'Cargo.toml'
$runtimeDir = Join-Path (Join-Path $root 'src-tauri') 'runtime'
$runtimeLoader = Join-Path $runtimeDir 'WebView2Loader.dll'
$loaderHash = '86545B66CDB0603BC26B626FB9AD610CB6E71F28D468F5EA66DF23B03DDA96D5'

$script:CargoPrefix = @()
$hostTriple = Get-RustcHost
if ($hostTriple -notmatch 'windows-gnu$') {
    $rustup = Get-Command rustup -ErrorAction SilentlyContinue
    if (-not $rustup) {
        throw "GNU Rust is required, but rustc host is '$hostTriple' and rustup is unavailable"
    }
    $toolchains = & $rustup.Source toolchain list 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "rustup toolchain list failed with exit code $LASTEXITCODE"
    }
    $gnuLine = $toolchains |
        Where-Object { "$_" -match '^(\S*x86_64-pc-windows-gnu)\b' } |
        Select-Object -First 1
    if (-not $gnuLine) {
        throw 'GNU Rust is required, but no installed x86_64-pc-windows-gnu toolchain was found'
    }
    $toolchain = [regex]::Match("$gnuLine", '^(\S*x86_64-pc-windows-gnu)\b').Groups[1].Value
    $script:CargoPrefix = @("+$toolchain")
    Write-Output "[b01] using installed GNU toolchain: $toolchain"
}

if (Test-Path -LiteralPath $runtimeLoader -PathType Leaf) {
    $existingHash = (Get-FileHash -LiteralPath $runtimeLoader -Algorithm SHA256).Hash.ToUpperInvariant()
    if ($existingHash -ne $loaderHash) {
        Write-Stderr "Existing WebView2Loader.dll hash mismatch: expected $loaderHash, found $existingHash"
        exit 1
    }
    Write-Output "[b01] verified existing runtime loader sha256=$existingHash"
} else {
    Write-Output '[b01] WebView2Loader.dll is absent; resolving the pinned local Cargo package'

    $metadataDisplayArgs = @('cargo')
    if ($script:CargoPrefix.Count -gt 0) {
        $metadataDisplayArgs += $script:CargoPrefix
    }
    $metadataDisplayArgs += @(
        'metadata',
        '--locked',
        '--offline',
        '--format-version', '1',
        '--manifest-path', 'src-tauri/Cargo.toml',
        '--filter-platform', 'x86_64-pc-windows-gnu'
    )
    Write-Output ("[b01] loader lookup command: " + ($metadataDisplayArgs -join ' '))

    $metadataArgs = @()
    $metadataArgs += $script:CargoPrefix
    $metadataArgs += @(
        'metadata',
        '--locked',
        '--offline',
        '--format-version', '1',
        '--manifest-path', $manifestPath,
        '--filter-platform', 'x86_64-pc-windows-gnu'
    )
    $metadataLines = & cargo @metadataArgs
    $metadataExit = $LASTEXITCODE
    if ($metadataExit -ne 0) {
        Write-Stderr "cargo metadata failed with exit code $metadataExit"
        exit $metadataExit
    }

    $metadataJson = ($metadataLines -join "`n")
    try {
        $metadata = $metadataJson | ConvertFrom-Json
    } catch {
        Write-Stderr "Could not parse cargo metadata JSON: $($_.Exception.Message)"
        exit 1
    }

    $package = $metadata.packages |
        Where-Object { $_.name -eq 'webview2-com-sys' } |
        Select-Object -First 1
    if (-not $package) {
        Write-Stderr 'cargo metadata did not contain the pinned webview2-com-sys package'
        exit 1
    }

    $packageDir = Split-Path -Parent $package.manifest_path
    $loaderSource = Join-Path (Join-Path $packageDir 'x64') 'WebView2Loader.dll'
    if (-not (Test-Path -LiteralPath $loaderSource -PathType Leaf)) {
        Write-Stderr "Pinned WebView2 loader is missing from local Cargo metadata at $loaderSource"
        exit 1
    }

    $sourceHash = (Get-FileHash -LiteralPath $loaderSource -Algorithm SHA256).Hash.ToUpperInvariant()
    if ($sourceHash -ne $loaderHash) {
        Write-Stderr "Unexpected WebView2 loader hash at $loaderSource`: expected $loaderHash, found $sourceHash"
        exit 1
    }

    if (-not (Test-Path -LiteralPath $runtimeDir -PathType Container)) {
        New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    }
    Copy-Item -LiteralPath $loaderSource -Destination $runtimeLoader -Force

    $stagedHash = (Get-FileHash -LiteralPath $runtimeLoader -Algorithm SHA256).Hash.ToUpperInvariant()
    if ($stagedHash -ne $loaderHash) {
        Write-Stderr "Staged WebView2Loader.dll hash mismatch: expected $loaderHash, found $stagedHash"
        exit 1
    }
    Write-Output "[b01] staged runtime/WebView2Loader.dll source=$loaderSource sha256=$stagedHash"
}

$testArgs = @()
$testArgs += $script:CargoPrefix
$testArgs += @(
    'test',
    '--locked',
    '--offline',
    '--manifest-path', $manifestPath,
    '--test', 'regression'
)
if ($Filter -ne '') {
    $testArgs += $Filter
}
$testArgs += '--'
$testArgs += '--nocapture'

$log = New-Object System.Collections.Generic.List[string]
& cargo @testArgs 2>&1 | ForEach-Object {
    $line = "$_"
    $log.Add($line)
}
$testExit = $LASTEXITCODE

foreach ($line in $log) {
    Write-Output $line
}

if ($testExit -ne 0) {
    Write-Stderr "cargo test failed with exit code $testExit"
    exit $testExit
}

$executed = 0
$summaryFound = $false
foreach ($line in $log) {
    $match = [regex]::Match(
        $line,
        '^\s*test result:\s+(?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;'
    )
    if ($match.Success) {
        $summaryFound = $true
        $executed += [int]$match.Groups[1].Value
        $executed += [int]$match.Groups[2].Value
    }
}

if (-not $summaryFound) {
    Write-Stderr 'cargo test produced no result summary; refusing to treat the selection as executed'
    exit 1
}

if ($executed -le 0) {
    if ($Filter -ne '') {
        Write-Stderr "Zero tests executed for filter '$Filter'; refusing an empty test selection"
    } else {
        Write-Stderr 'Zero tests executed; refusing an empty test suite'
    }
    exit 1
}

Write-Output "[b01] executed test count: $executed"
exit 0
