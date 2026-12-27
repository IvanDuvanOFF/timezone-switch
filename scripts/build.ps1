[CmdletBinding()]
param([string]$Version)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/version.ps1"
$Version = Get-ReleaseVersion -Version $Version
$root = Split-Path $PSScriptRoot
$previousToolchain = $env:RUSTUP_TOOLCHAIN
Push-Location $root
try {
    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
    foreach ($tool in 'cargo', 'gcc', 'objdump', 'windres', 'npm.cmd') {
        Get-Command $tool -ErrorAction Stop | Out-Null
    }
    $manifest = 'src-tauri/Cargo.toml'
    $metadata = cargo metadata --locked --format-version 1 --manifest-path $manifest --filter-platform x86_64-pc-windows-gnu | ConvertFrom-Json
    if ($LASTEXITCODE) { throw 'Cargo metadata failed' }
    $package = $metadata.packages | Where-Object name -eq 'webview2-com-sys'
    $loader = Join-Path (Split-Path $package.manifest_path) 'x64/WebView2Loader.dll'
    if ((Get-FileHash $loader).Hash -ne '86545B66CDB0603BC26B626FB9AD610CB6E71F28D468F5EA66DF23B03DDA96D5') {
        throw 'Unexpected WebView2 loader. Review the pinned dependency before packaging.'
    }
    New-Item -ItemType Directory -Force -Path src-tauri/runtime | Out-Null
    Copy-Item -LiteralPath $loader -Destination src-tauri/runtime/WebView2Loader.dll
    $config = Join-Path $root 'src-tauri/runtime/release.json'
    @{ version = $Version } | ConvertTo-Json | Set-Content -Encoding utf8NoBOM -LiteralPath $config
    npm.cmd run tauri build -- --no-bundle --ci --config "$config" -- --locked
    if ($LASTEXITCODE) { throw 'Tauri build failed' }
    $exe = Join-Path $metadata.target_directory 'release/timezone-switch.exe'
    $imports = objdump -p $exe
    if ($LASTEXITCODE -or ($imports -match 'DLL Name:\s*WebView2Loader')) { throw 'External loader dependency' }
    Assert-ReleaseVersion $exe $Version
    $release = Join-Path $root "dist-native/$Version"
    New-Item -ItemType Directory -Force -Path $release | Out-Null
    Copy-Item -LiteralPath $exe -Destination "$release/TimezoneSwitch.exe"
    Write-Output "Portable: $release/TimezoneSwitch.exe"
} finally {
    $env:RUSTUP_TOOLCHAIN = $previousToolchain
    Pop-Location
}
