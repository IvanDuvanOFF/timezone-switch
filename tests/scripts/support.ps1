Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:ContractCases = [Collections.Generic.List[object]]::new()
$script:Repository = Split-Path (Split-Path $PSScriptRoot)

function Add-ContractCase([string]$Id, [string]$Name, [scriptblock]$Body, $Context = $null) {
    $script:ContractCases.Add([pscustomobject]@{ Id=$Id; Name=$Name; Body=$Body; Context=$Context })
}
function Assert-True($Condition, [string]$Message = 'Assertion failed') { if (!$Condition) { throw $Message } }
function Assert-Equal($Actual, $Expected, [string]$Message = 'Values differ') {
    $a = ConvertTo-Json -InputObject $Actual -Depth 50 -Compress
    $e = ConvertTo-Json -InputObject $Expected -Depth 50 -Compress
    if ($a -cne $e) { throw "$Message. Expected $e; actual $a" }
}
function Assert-Throws([scriptblock]$Action, [string]$Pattern) {
    $caught = $null
    try { & $Action | Out-Null } catch { $caught = $_ }
    Assert-True ($null -ne $caught) 'Expected an exception'
    Assert-True ($caught.Exception.Message -match $Pattern) "Unexpected exception: $caught"
}
function Get-ScriptAst([string]$Path) {
    $tokens=$null; $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($Path,[ref]$tokens,[ref]$errors)
    Assert-Equal @($errors).Count 0 "Parse errors in $Path"
    return $ast
}
function New-ContractFixture([string]$Fault = '') {
    $root=Join-Path $script:Repository ('.build/TZ-006-B09/'+[guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path "$root/scripts","$root/src-tauri/runtime","$root/cargo/x64","$root/target/release","$root/installer","$root/tools","$root/dist-native/0.1.42" -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $script:Repository 'scripts/version.ps1'),(Join-Path $script:Repository 'scripts/build.ps1'),(Join-Path $script:Repository 'scripts/build-installer.ps1'),(Join-Path $script:Repository 'scripts/smoke.ps1') -Destination "$root/scripts"
    Copy-Item -LiteralPath (Join-Path $script:Repository 'installer/setup.nsi') -Destination "$root/installer/setup.nsi"
    '{"version":"0.1.1"}' | Set-Content -LiteralPath "$root/package.json"
    [IO.File]::WriteAllText("$root/target/release/timezone-switch.exe",'portable-fixture-v1')
    [IO.File]::WriteAllText("$root/dist-native/0.1.42/TimezoneSwitch.exe",'portable-fixture-v1')
    [IO.File]::WriteAllText("$root/dist-native/0.1.42/TimezoneSwitch-0.1.42-Setup.exe",'setup-fixture-never-execute')
    $loader=Join-Path $script:Repository 'src-tauri/runtime/WebView2Loader.dll'
    Assert-True (Test-Path -LiteralPath $loader) 'BLOCKED: B01 pinned runtime loader required'
    Copy-Item -LiteralPath $loader -Destination "$root/cargo/x64/WebView2Loader.dll"
    if ($Fault -eq 'loader-hash') { [IO.File]::WriteAllText("$root/cargo/x64/WebView2Loader.dll",'wrong') }
    return [pscustomobject]@{ Root=$root; Fault=$Fault; Ledger=[Collections.Generic.List[object]]::new(); ToolFunctions=[Collections.Generic.List[string]]::new() }
}
function Add-FakeCall([string]$Name, [object[]]$Arguments) {
    $global:TzContractFixture.Ledger.Add([pscustomobject]@{ Name=$Name; Args=@($Arguments | ForEach-Object { "$_" }) })
}
function Install-FakeTool([string]$Path, [string]$Kind) {
    # Exact-path PowerShell functions take precedence over external commands.
    # No fake .exe is ever started; every extracted-tool call resolves here.
    $body = if ($Kind -eq 'compiler') { { Invoke-FakeCompiler @args } } else { { Invoke-FakeZip @args } }
    Set-Item -LiteralPath "Function:global:$Path" -Value $body
    $global:TzContractFixture.ToolFunctions.Add($Path)
}
function Invoke-FakeCompiler {
    Add-FakeCall compiler $args
    $global:LASTEXITCODE=0
    if (@($args) -contains '/VERSION') { if ($global:TzContractFixture.Fault -eq 'compiler-version') { $global:LASTEXITCODE=9 }; return }
    if ($global:TzContractFixture.Fault -eq 'compiler') { $global:LASTEXITCODE=9 }
}
function Invoke-FakeZip {
    Add-FakeCall zip $args
    $global:LASTEXITCODE=0
    $output=@($args | Where-Object { "$_" -like '-o*' })[0].Substring(2)
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    if ($output -like '*\full') {
        if ($global:TzContractFixture.Fault -eq 'full-unpack') { $global:LASTEXITCODE=9; return }
        Install-FakeTool (Join-Path $output '7z.exe') zip
    } elseif ($output -like '*\nsis') {
        if ($global:TzContractFixture.Fault -eq 'nsis-unpack') { $global:LASTEXITCODE=9; return }
        Install-FakeTool (Join-Path $output 'Bin/makensis.exe') compiler
    } elseif ($output -like '*\verify') {
        if ($global:TzContractFixture.Fault -eq 'extract') { $global:LASTEXITCODE=9; return }
        if ($global:TzContractFixture.Fault -ne 'zero-payload') {
            [IO.File]::WriteAllText((Join-Path $output 'TimezoneSwitch.exe'),$(if ($global:TzContractFixture.Fault -eq 'payload-hash') {'corrupt'} else {'portable-fixture-v1'}))
        }
        if ($global:TzContractFixture.Fault -eq 'two-payload') {
            New-Item -ItemType Directory -Path "$output/extra" -Force | Out-Null
            [IO.File]::WriteAllText("$output/extra/TimezoneSwitch.exe",'portable-fixture-v1')
        }
    } else { throw "Unexpected extracted-tool destination: $output" }
}
function Invoke-ContractFixture($Fixture, [scriptblock]$Action) {
    $previousFixture=Get-Variable TzContractFixture -Scope Global -ErrorAction SilentlyContinue
    $global:TzContractFixture=$Fixture
    $oldLocation=Get-Location; $oldToolchain=$env:RUSTUP_TOOLCHAIN
    $oldExit=Get-Variable LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
    function cargo {
        Add-FakeCall cargo $args; $global:LASTEXITCODE=0
        if ($global:TzContractFixture.Fault -eq 'metadata') { $global:LASTEXITCODE=7 }
        @{packages=@(@{name='webview2-com-sys';manifest_path="$($global:TzContractFixture.Root)/cargo/Cargo.toml"});target_directory="$($global:TzContractFixture.Root)/target"} | ConvertTo-Json -Depth 5 -Compress
    }
    function npm.cmd { Add-FakeCall npm $args; $global:LASTEXITCODE=$(if ($global:TzContractFixture.Fault -eq 'npm') {8} else {0}) }
    function gcc { throw 'Unexpected gcc invocation' }
    function windres { throw 'Unexpected windres invocation' }
    function objdump { Add-FakeCall objdump $args; $global:LASTEXITCODE=$(if ($global:TzContractFixture.Fault -eq 'objdump') {6} else {0}); if ($global:TzContractFixture.Fault -eq 'external-loader') {'DLL Name: WebView2Loader.dll'} else {'DLL Name: KERNEL32.dll'} }
    function Get-Command { param([string]$Name) if ($global:TzContractFixture.Fault -eq 'missing-tool' -and $Name -eq 'gcc') {throw 'missing gcc'}; Microsoft.PowerShell.Core\Get-Command $Name -ErrorAction Stop }
    function Get-Item {
        param([string]$LiteralPath)
        if ($LiteralPath -like '*.exe') {
            Add-FakeCall resource @($LiteralPath)
            $version=if ($global:TzContractFixture.Fault -eq 'resource' -or ($global:TzContractFixture.Fault -eq 'setup-version' -and $LiteralPath -like '*-Setup.exe')) {'0.1.99'} else {'0.1.42'}
            return [pscustomobject]@{VersionInfo=[pscustomobject]@{FileVersion=$version;ProductVersion=$version;FileVersionRaw=[version]"$version.0";ProductVersionRaw=[version]"$version.0"}}
        }
        Microsoft.PowerShell.Management\Get-Item -LiteralPath $LiteralPath -ErrorAction Stop
    }
    function Invoke-WebRequest { throw 'BLOCKED: network forbidden in script contracts; provision verified archive cache via approved build-installer preparation' }
    function Start-Process { throw 'Process startup forbidden in script contracts' }
    function tar.exe {
        Add-FakeCall tar $args; $global:LASTEXITCODE=0
        if ($global:TzContractFixture.Fault -eq 'tar') { $global:LASTEXITCODE=5; return }
        $work=$args[[array]::IndexOf($args,'-C')+1]
        Install-FakeTool (Join-Path $work 'package/win/x64/7za.exe') zip
    }
    try { & $Action $Fixture } finally {
        foreach ($name in $Fixture.ToolFunctions) { Remove-Item -LiteralPath "Function:global:$name" }
        $env:RUSTUP_TOOLCHAIN=$oldToolchain
        Set-Location -LiteralPath $oldLocation.Path
        if ($null -ne $oldExit) { $global:LASTEXITCODE=$oldExit.Value } else { Remove-Variable LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue }
        if ($null -ne $previousFixture) { $global:TzContractFixture=$previousFixture.Value } else { Remove-Variable TzContractFixture -Scope Global -ErrorAction SilentlyContinue }
        # Verify containment before recursive cleanup; no production tree is eligible.
        $allowed=[IO.Path]::GetFullPath((Join-Path $script:Repository '.build/TZ-006-B09'))+[IO.Path]::DirectorySeparatorChar
        $resolved=[IO.Path]::GetFullPath($Fixture.Root)
        if (!$resolved.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe fixture cleanup path' }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
function Copy-VerifiedToolArchives($Fixture) {
    foreach ($name in '7zip-bin.tgz','nsis.7z','7z2501-x64.exe') {
        $source=Join-Path $script:Repository ".build/installer/$name"
        Assert-True (Test-Path -LiteralPath $source) "BLOCKED: verified installer tool cache missing: $name; run approved preparation first"
        Copy-Item -LiteralPath $source -Destination (Join-Path $Fixture.Root "tools/$name")
    }
}
