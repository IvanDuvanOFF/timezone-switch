function Read-Workflows {
    $json=& node (Join-Path $PSScriptRoot 'parse-workflows.mjs') (Join-Path $script:Repository '.github/workflows/ci.yaml') (Join-Path $script:Repository '.github/workflows/cd.yaml')
    if ($LASTEXITCODE) { throw 'Workflow YAML parsing failed' }
    return ($json | ConvertFrom-Json -AsHashtable)
}
function Find-RunStep($Steps, [string]$Command) {
    $found=@($Steps | Where-Object { $_.ContainsKey('run') -and $_.run -eq $Command })
    Assert-Equal $found.Count 1 "Expected one step: $Command"
    return $found[0]
}
function Get-StepIndex($Steps, $Step) { for($i=0;$i -lt $Steps.Count;$i++) { if ([object]::ReferenceEquals($Steps[$i],$Step)) {return $i} }; throw 'Step absent' }
function Assert-NoBypass($Workflow) {
    foreach($job in $Workflow.jobs.Values) {
        Assert-True (!$job.ContainsKey('continue-on-error')) 'Job failure bypass'
        if ($job.ContainsKey('if')) { Assert-True ($job.if -notmatch 'always\(|failure\(|cancelled\(') 'Job unconditional failure bypass' }
        if($job.ContainsKey('steps')) {
            foreach($step in $job.steps) {
                Assert-True (!$step.ContainsKey('continue-on-error')) 'Step failure bypass'
                if ($step.ContainsKey('if')) { Assert-True ($step.if -notmatch 'always\(|failure\(|cancelled\(') 'Step unconditional failure bypass' }
                if ($step.ContainsKey('run')) { Assert-True ($step.run -notmatch 'passWithNoTests|\|\|\s*true|exit\s+0|--watch|--filter| -Filter ') 'Nonblocking/filtered test path' }
            }
        }
    }
}
function Get-GateStages($Workflow) {
    $stages=[Collections.Generic.List[object]]::new()
    foreach($step in $Workflow.jobs.build.steps) {
        if (!$step.ContainsKey('run')) {continue}
        $stage=switch -Regex ($step.run) {
            '^npm\.cmd ci$' {'npm-ci';break}
            '^npm\.cmd run typecheck$' {'types';break}
            '^\./node_modules/\.bin/vue-tsc\.cmd ' {'test-types';break}
            '^npm\.cmd run test:unit$' {'vue';break}
            '^cargo fetch --locked ' {'prepare';break}
            '^\./scripts/build\.ps1 ' {'build';break}
            '^\./tests/scripts/run-rust-tests\.ps1$' {'rust';break}
            '^\./scripts/build-installer\.ps1 ' {'package';break}
            '^\./scripts/smoke\.ps1 ' {'smoke';break}
            '^\./tests/scripts/run-contracts\.ps1$' {'contracts';break}
            default {$null}
        }
        if($null -ne $stage) { $stages.Add(@{Stage=$stage;Step=$step;Run=$step.run}) }
    }
    return ,$stages.ToArray()
}
function Invoke-GateDriver($Workflow, [string]$Fault = '') {
    # Execute extracted run blocks, substituting only their external command ASTs.
    # Actual $LASTEXITCODE/throw flow is preserved. No upload action is invoked.
    $ledger=[Collections.Generic.List[string]]::new(); $commandLedger=[Collections.Generic.List[string]]::new()
    $stages=Get-GateStages $Workflow
    function Invoke-FakeGateCommand([string]$Stage, [string]$Command) {
        $commandLedger.Add($Command); $ledger.Add($Stage)
        $global:LASTEXITCODE=if ($Fault -eq $Stage -or ($Fault -eq 'vue-empty' -and $Stage -eq 'vue') -or ($Fault -eq 'rust-zero' -and $Stage -eq 'rust')) {1} else {0}
    }
    $oldExit=Get-Variable LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
    try {
        foreach($stage in $stages) {
            $tokens=$null; $errors=$null
            $ast=[Management.Automation.Language.Parser]::ParseInput($stage.Run,[ref]$tokens,[ref]$errors)
            Assert-Equal @($errors).Count 0 'Invalid workflow run block'
            $commands=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true))
            Assert-Equal $commands.Count 1 "Unexpected command boundary count in $($stage.Stage)"
            # Only the reviewed native command and, for preparation, the reviewed
            # explicit nonzero check may be executed. Reject arbitrary additions.
            $expected=if($stage.Stage -eq 'prepare') {"cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu`nif (`$LASTEXITCODE) { throw 'Locked Rust dependency preparation failed' }"}else{$commands[0].Extent.Text}
            Assert-Equal $stage.Run.Trim().Replace("`r`n","`n") $expected
            $site=$commands[0].Extent
            $replacement="Invoke-FakeGateCommand '$($stage.Stage)' '"+$site.Text.Replace("'","''")+"'"
            $text=$stage.Run.Substring(0,$site.StartOffset)+$replacement+$stage.Run.Substring($site.EndOffset)
            & ([scriptblock]::Create($text))
            # GitHub's pwsh wrapper propagates native nonzero status at block end.
            if($global:LASTEXITCODE) { return @{Exit=1;Ledger=$ledger.ToArray();Commands=$commandLedger.ToArray();Upload=$false} }
        }
        return @{Exit=0;Ledger=$ledger.ToArray();Commands=$commandLedger.ToArray();Upload=$true}
    } catch { return @{Exit=1;Ledger=$ledger.ToArray();Commands=$commandLedger.ToArray();Upload=$false;Error="$_"} }
    finally { if($null -ne $oldExit){$global:LASTEXITCODE=$oldExit.Value}else{Remove-Variable LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue} }
}
function Invoke-RustWrapperControl([string]$Scenario) {
    $f=New-ContractFixture
    Invoke-ContractFixture $f {
        param($f)
        New-Item -ItemType Directory -Path "$($f.Root)/tests/scripts" -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $script:Repository 'tests/scripts/run-rust-tests.ps1') -Destination "$($f.Root)/tests/scripts/run-rust-tests.ps1"
        Copy-Item -LiteralPath "$($f.Root)/cargo/x64/WebView2Loader.dll" -Destination "$($f.Root)/src-tauri/runtime/WebView2Loader.dll"
        $bootstrap=@'
param([string]$Scenario,[string]$Wrapper,[string]$Bin)
$ErrorActionPreference='Stop'
$env:PATH="$Bin;$env:PATH"
$global:TzRustScenario=$Scenario
function cargo {
    if($global:TzRustScenario -eq 'assertion') { 'test result: FAILED. 0 passed; 1 failed;'; $global:LASTEXITCODE=101 }
    else { 'test result: ok. 0 passed; 0 failed;'; $global:LASTEXITCODE=0 }
}
& $Wrapper
exit $LASTEXITCODE
'@
        $path=Join-Path $f.Root 'wrapper-control.ps1'; [IO.File]::WriteAllText($path,$bootstrap)
        $bin=Join-Path $f.Root 'bin'; New-Item -ItemType Directory -Path $bin | Out-Null
        [IO.File]::WriteAllText("$bin/rustc.cmd","@echo host: x86_64-pc-windows-gnu`r`n@exit /b 0`r`n")
        if($Scenario -eq 'loader') { [IO.File]::WriteAllText("$($f.Root)/src-tauri/runtime/WebView2Loader.dll",'wrong') }
        $output=@(& pwsh -NoProfile -File $path -Scenario $Scenario -Wrapper "$($f.Root)/tests/scripts/run-rust-tests.ps1" -Bin $bin 2>&1)
        $code=$LASTEXITCODE
        Assert-True ($code -ne 0) "Rust wrapper accepted $Scenario (exit $code): $output"
        Assert-True ([bool]($output -match $(switch($Scenario){assertion{'cargo test failed'};loader{'hash mismatch'};default{'Zero tests executed'}}))) "Unexpected Rust negative control: $output"
    }
}
function Assert-CaseCoverage($Rows, [string[]]$Expected) {
    $ids=@($Rows | ForEach-Object Id)
    Assert-Equal @($ids | Select-Object -Unique).Count $ids.Count 'Duplicate case IDs'
    $missing=@($Expected | Where-Object {$_ -notin $ids}); $extra=@($ids | Where-Object {$_ -notin $Expected})
    Assert-True ($missing.Count -eq 0 -and $extra.Count -eq 0) "Missing/unmapped IDs: $missing / $extra"
}

Add-ContractCase TC-006-B10-01 'parsed triggers, permissions, credentials and event fixture routing' {
    $p=Read-Workflows; $ci=$p.workflows[0]; $cd=$p.workflows[1]
    Assert-Equal $p.parser 'yaml@2.8.2'
    Assert-Equal @($ci.on.Keys | Sort-Object) @('pull_request','workflow_call')
    Assert-Equal $ci.on.pull_request.branches @('master'); Assert-Equal $cd.on.push.branches @('master')
    Assert-Equal $ci.permissions.contents 'read'; Assert-Equal $cd.permissions.contents 'read'
    Assert-Equal @($cd.jobs.Values | Where-Object {$_.ContainsKey('uses')}).Count 1
    Assert-Equal $cd.jobs.build.uses './.github/workflows/ci.yaml'
    Assert-Equal $cd.jobs.release.permissions.contents 'write'; Assert-Equal $cd.jobs.release.needs 'build'
    Assert-Equal $cd.jobs.release.if "github.event_name == 'push' && github.ref == 'refs/heads/master' && !github.event.deleted"
    foreach($job in $ci.jobs.Values) { Assert-True (!$job.ContainsKey('permissions')) 'CI grants unexpected job permissions' }
    foreach($step in $ci.jobs.build.steps | Where-Object {$_.ContainsKey('uses') -and $_.uses -like 'actions/checkout@*'}) { Assert-Equal $step.with.'persist-credentials' $false }
    foreach($event in @(@{Name='pull_request';Branch='master';Deleted=$false;Build=$true;Release=$false},@{Name='push';Branch='master';Deleted=$false;Build=$true;Release=$true},@{Name='push';Branch='feature';Deleted=$false;Build=$false;Release=$false},@{Name='push';Branch='master';Deleted=$true;Build=$true;Release=$false})) {
        $pr=$event.Name -eq 'pull_request' -and $ci.on.pull_request.branches -contains $event.Branch
        $push=$event.Name -eq 'push' -and $cd.on.push.branches -contains $event.Branch
        Assert-Equal ([bool]($pr -or $push)) $event.Build
        Assert-Equal ([bool]($push -and !$event.Deleted)) $event.Release
    }
    Assert-NoBypass $ci; Assert-NoBypass $cd
}
Add-ContractCase TC-006-B10-02 'complete extracted run graph and dependency/loader/cache ordering' {
    $p=Read-Workflows; $ci=$p.workflows[0]; $steps=$ci.jobs.build.steps
    $stages=Get-GateStages $ci
    Assert-Equal @($stages | ForEach-Object Stage) @('npm-ci','types','test-types','vue','prepare','build','rust','package','smoke','contracts')
    $rust=Find-RunStep $steps './tests/scripts/run-rust-tests.ps1'
    Assert-Equal $rust.env.RUSTUP_TOOLCHAIN 'stable-x86_64-pc-windows-gnu'; Assert-Equal $rust.env.CARGO_NET_OFFLINE 'true'
    $prepare=@($steps | Where-Object {$_.ContainsKey('id') -and $_.id -eq 'test-dependencies'})[0]
    Assert-True ($prepare.run -match '^cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu') 'Locked dependency restore absent'
    $build=Find-RunStep $steps './scripts/build.ps1 -Version $env:VERSION'
    Assert-True ((Get-StepIndex $steps $prepare) -lt (Get-StepIndex $steps $build)) 'Fetch after compile'
    Assert-True ((Get-StepIndex $steps $build) -lt (Get-StepIndex $steps $rust)) 'Loader not staged before offline wrapper'
    $contracts=Find-RunStep $steps './tests/scripts/run-contracts.ps1'
    $package=Find-RunStep $steps './scripts/build-installer.ps1 -Version $env:VERSION'
    Assert-True ((Get-StepIndex $steps $package) -lt (Get-StepIndex $steps $contracts)) 'Verified archive cache absent before contracts'
    $upload=@($steps | Where-Object {$_.ContainsKey('id') -and $_.id -eq 'upload'})[0]
    Assert-Equal $upload.if "github.event_name == 'push'"
    Assert-True ((Get-StepIndex $steps $contracts) -lt (Get-StepIndex $steps $upload)) 'Upload before gates'
    $packageJson=Get-Content -Raw (Join-Path $script:Repository 'package.json') | ConvertFrom-Json
    Assert-Equal $packageJson.scripts.'test:unit' 'vitest run'
    $driver=Invoke-GateDriver $ci
    Assert-Equal $driver.Exit 0
    Assert-Equal $driver.Ledger @('npm-ci','types','test-types','vue','prepare','build','rust','package','smoke','contracts')
    Assert-True $driver.Upload 'Successful driver never reached artifact sentinel'
}
Add-ContractCase TC-006-B10-03 'gate fault injection, real Rust count/failure control and contract runner negatives' {
    $p=Read-Workflows; Assert-NoBypass $p.workflows[0]; Assert-NoBypass $p.workflows[1]
    foreach($fault in 'vue','rust','contracts','vue-empty','rust-zero','prepare') {
        $driver=Invoke-GateDriver $p.workflows[0] $fault
        Assert-Equal $driver.Exit 1 "Driver accepted $fault"; Assert-True (!$driver.Upload) "Upload reached after $fault"
        $terminal=switch($fault){'vue-empty'{'vue'};'rust-zero'{'rust'};default{$fault}}
        Assert-Equal $driver.Ledger[-1] $terminal "Driver failed at wrong stage for $fault"
    }
    foreach($scenario in 'assertion','zero','loader') { Invoke-RustWrapperControl $scenario }
    # Real Vitest negative controls use a fresh, isolated include/root; never
    # mutate a project assertion or infer its count behavior from the driver fake.
    $f=New-ContractFixture
    Invoke-ContractFixture $f {
        param($f)
        New-Item -ItemType Directory -Path "$($f.Root)/cases" -Force | Out-Null
        [IO.File]::WriteAllText("$($f.Root)/vitest.config.mjs","export default { test: { include: ['cases/*.spec.ts'] } }")
        $vitest=Join-Path $script:Repository 'node_modules/vitest/vitest.mjs'
        $output=@(& node $vitest run --root $f.Root --config "$($f.Root)/vitest.config.mjs" --no-color 2>&1)
        Assert-Equal $LASTEXITCODE 1
        Assert-True ([bool]($output -match 'No test files found')) "Vue zero-test path not reached: $output"
        [IO.File]::WriteAllText("$($f.Root)/cases/failure.spec.ts","import { expect, test } from 'vitest'; test('intentional B10 negative control', () => expect(1).toBe(2));")
        $output=@(& node $vitest run --root $f.Root --config "$($f.Root)/vitest.config.mjs" --no-color 2>&1)
        Assert-Equal $LASTEXITCODE 1
        Assert-True ([bool]($output -match 'AssertionError')) "Vue assertion path not reached: $output"
    }
    # Exercise the actual runner with a disposable failing suite and no discovered cases.
    $f=New-ContractFixture
    Invoke-ContractFixture $f {
        param($f)
        $dir=Join-Path $f.Root 'tests/scripts'; New-Item -ItemType Directory -Path $dir -Force | Out-Null
        Copy-Item -LiteralPath "$PSScriptRoot/run-contracts.ps1","$PSScriptRoot/support.ps1" -Destination $dir
        [IO.File]::WriteAllText("$dir/build-contracts.Tests.ps1","Add-ContractCase TC-006-B09-01 'intentional failure' { Assert-Equal 1 2 }")
        $output=@(& pwsh -NoProfile -File "$dir/run-contracts.ps1" -Batch B09 2>&1); Assert-Equal $LASTEXITCODE 1; Assert-True ([bool]($output -match '1 failed')) 'Assertion not executed'
        [IO.File]::WriteAllText("$dir/build-contracts.Tests.ps1",'')
        $output=@(& pwsh -NoProfile -File "$dir/run-contracts.ps1" -Batch B09 2>&1); Assert-Equal $LASTEXITCODE 1; Assert-True ([bool]($output -match 'Zero contract tests discovered')) 'Zero-case guard not executed'
        $output=@(& pwsh -NoProfile -File "$dir/run-contracts.ps1" 2>&1); Assert-True ($LASTEXITCODE -ne 0); Assert-True ([bool]($output -match 'Required B10 suite missing')) 'Missing suite silently accepted'
        [IO.File]::WriteAllText("$dir/build-contracts.Tests.ps1","Add-ContractCase TC-006-B09-01 'present suite' { Assert-Equal 1 1 }")
        [IO.File]::WriteAllText("$dir/workflows.Tests.ps1",'')
        $output=@(& pwsh -NoProfile -File "$dir/run-contracts.ps1" 2>&1); Assert-Equal $LASTEXITCODE 1; Assert-True ([bool]($output -match 'Zero contract tests discovered in required suite B10')) 'Empty B10 hidden by B09'
    }
}
Add-ContractCase TC-006-B10-04 'exact resolver, reviewed gates, narrow historical projection and unchanged CD protections' {
    $p=Read-Workflows
    $ci=$p.workflows[0]; $cd=$p.workflows[1]
    $version=@($ci.jobs.build.steps | Where-Object { $_.ContainsKey('id') -and $_.id -ceq 'version' })
    Assert-Equal $version.Count 1 'Exact resolver count'
    Assert-Equal @($version[0].Keys | Sort-Object) @('id','name','run') 'Exact resolver keys'
    Assert-Equal $version[0].name 'Resolve release version' 'Exact resolver name'
    $expectedRun=@(
        '. ./scripts/version.ps1'
        '$version = Get-ReleaseVersion'
        '"version=$version" >> $env:GITHUB_OUTPUT'
        '"VERSION=$version" >> $env:GITHUB_ENV'
        ''
    ) -join "`n"
    Assert-Equal $version[0].run $expectedRun 'Exact case-sensitive resolver including final LF'
    # The parser checks this raw step and all five complete gates before cloning
    # and restoring only the historical resolver line for the pinned projection.
    Assert-Equal $p.baselineProjection '6023ea10c9fd8e69f6f5832b85e2eb8c1637e7a6907dc2175c2c4742b51ae771'
    Assert-Equal $p.digests[1] '0ee8e423d4a32515ae9ccd6d934f130ccb0a8590aa076d3e9a6873ea359762b4'
    $expectedControls=@(
        @('old-run-argument','resolver: exact keys and content'),
        @('patch-arithmetic','resolver: exact keys and content'),
        @('drop-export','resolver: exact keys and content'),
        @('duplicate-version','resolver: unique version step'),
        @('conditional-version','resolver: exact keys and content'),
        @('checkout-ref','graph: pushed checkout SHA'),
        @('late-version','graph: resolver before npm ci'),
        @('duplicate-gate','gates: unique vue-tests'),
        @('weaken-gate','gates: exact test-dependencies'),
        @('unpin-action','pins: external action requires 40-hex SHA'),
        @('cd-tag-verification','cd: unexpected release graph drift')
    )
    Assert-Equal @($p.controls).Count $expectedControls.Count 'Workflow mutation control count'
    Assert-Equal @($p.controls | ForEach-Object name) @($expectedControls | ForEach-Object {$_[0]}) 'Workflow mutation control inventory'
    foreach($row in $expectedControls) {
        $control=@($p.controls | Where-Object name -CEQ $row[0])
        Assert-Equal $control.Count 1 "Mutation control $($row[0]) count"
        Assert-Equal $control[0].reason $row[1] "Mutation control $($row[0]) rejection reason"
        Assert-Equal $control[0].originalsUnchanged $true "Mutation control $($row[0]) original graphs"
        Write-Output "Workflow control $($row[0]): $($control[0].reason); originals unchanged"
    }
    foreach($workflow in $p.workflows) {
        foreach($job in $workflow.jobs.Values) {
            if($job.ContainsKey('steps')) {foreach($step in $job.steps) {if($step.ContainsKey('uses')) { Assert-True ($step.uses -match '@[0-9a-f]{40}$') 'Unpinned external action' }}}
        }
    }
    # Static branch inspection supplements the pinned full parsed CD digest.
    # Python and gh are never executed by this contract.
    $publish=@($cd.jobs.release.steps | Where-Object { $_.ContainsKey('name') -and $_.name -ceq 'Publish once for this push' })
    Assert-Equal $publish.Count 1 'Unique CD publication step'
    $source=$publish[0].run
    function Assert-CdSourceOrder([string[]]$Fragments, [string]$Label) {
        $position=-1
        foreach($fragment in $Fragments) {
            $next=$source.IndexOf($fragment,$position+1,[StringComparison]::Ordinal)
            Assert-True ($next -gt $position) "$Label missing/out-of-order: $fragment"
            $position=$next
        }
    }
    Assert-CdSourceOrder @(
        'version = env["VERSION"]'
        'tag, sha = "v" + version, env["GITHUB_SHA"]'
        'provenance = f"Source {sha} · Actions run {run}"'
        'hashes = {"TimezoneSwitch.exe": env["PORTABLE_HASH"],'
        'f"TimezoneSwitch-{version}-Setup.exe": env["SETUP_HASH"]}'
        'path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != digest.lower()'
        'raise SystemExit("Artifact mismatch for " + name)'
        'def api(endpoint, *args):'
        'ref = "refs/tags/" + tag'
        'if not matches:'
        'api("/git/refs", "-f", "ref=" + ref, "-f", "sha=" + sha)'
        'def verify_tag():'
        'target["type"] != "commit" or target["sha"] != sha'
        'raise SystemExit("Conflicting tag " + tag)'
        'verify_tag()'
        'pages = api("/releases?per_page=100", "--paginate", "--slurp")'
    ) 'Hash-before-release and immutable tag path'
    Assert-CdSourceOrder @(
        'if existing:'
        'release["body"] != provenance or release["target_commitish"] != sha'
        'raise SystemExit("Conflicting release " + tag)'
        'if not release["draft"]:'
        '{a["name"] for a in release["assets"] if a["state"] == "uploaded"} != set(hashes)'
        'raise SystemExit("Published release assets are incomplete")'
        'print("Already published " + tag)'
        'raise SystemExit(0)'
        'release = api("/releases", "-f", "tag_name=" + tag, "-f", "target_commitish=" + sha,'
        '"-F", "draft=true")'
    ) 'Conflicting provenance and published retry path'
    Assert-CdSourceOrder @(
        'present = {a["name"]: a["digest"] for a in release["assets"]}'
        'expected = {name: "sha256:" + digest.lower() for name, digest in hashes.items()}'
        'if any(expected.get(name) != digest for name, digest in present.items()):'
        'raise SystemExit("Draft assets differ from verified build")'
        'missing = [f for f in files if pathlib.Path(f).name not in present]'
        'if missing:'
        'subprocess.run(["gh", "release", "upload", tag, *missing, "--repo", repo], check=True)'
        'draft = api(endpoint)'
        'uploaded = {a["name"]: a["digest"] for a in draft["assets"] if a["state"] == "uploaded"}'
        'if not draft["draft"] or uploaded != expected:'
        'raise SystemExit("Draft verification failed")'
        'verify_tag()'
        'print(api(endpoint, "-X", "PATCH", "-F", "draft=false")["html_url"])'
    ) 'Digest-checked missing draft uploads and final publication guards'
    Assert-True ($source -cnotmatch '--clobber|"-X", "(?:PATCH|DELETE)",.*(?:refs|tags)') 'Tag move or published asset replacement path'
}
Add-ContractCase TC-006-B10-05 'lockfile/preparation contract only; fresh production execution remains separately blocked' {
    $package=Get-Content -Raw (Join-Path $script:Repository 'package.json') | ConvertFrom-Json -AsHashtable
    $lock=Get-Content -Raw (Join-Path $script:Repository 'package-lock.json') | ConvertFrom-Json -AsHashtable
    foreach($name in 'vitest','@vue/test-utils','jsdom','yaml') {
        Assert-True ($package.devDependencies.ContainsKey($name)) "Missing dev dependency $name"
        Assert-True ($lock.packages.ContainsKey("node_modules/$name")) "Unlocked test dependency $name"
        Assert-True ([bool]$lock.packages["node_modules/$name"].integrity) "Missing package integrity $name"
    }
    Assert-Equal $package.devDependencies.yaml '2.8.2'
    Write-Output 'LIMITATION TC-006-B10-05: clean dependency restore/build/package/smoke not executed; existing caches used locally. Requires separately authorized fresh workspace/network/build execution. Configuration assertions do not satisfy that scenario.'
}
Add-ContractCase TC-006-B10-06 '67-ID evidence map, ten pending manual IDs, missing-ID negative control' {
    $counts=@(5,7,8,7,4,8,9,7,6,6); $expected=[Collections.Generic.List[string]]::new(); $rows=[Collections.Generic.List[object]]::new()
    $paths=@('src-tauri/tests/regression/harness.rs','src-tauri/tests/regression/search.rs','src-tauri/tests/regression/adapters.rs','src-tauri/tests/regression/data_geometry.rs','tests/unit/b05-harness.spec.ts','tests/unit/b06-visible-ui.spec.ts','tests/unit/b07-async-ui.spec.ts','src-tauri/tests/regression/orchestration.rs','tests/scripts/build-contracts.Tests.ps1','tests/scripts/workflows.Tests.ps1')
    for($batch=1;$batch -le 10;$batch++) {
        $source=Get-Content -Raw (Join-Path $script:Repository $paths[$batch-1])
        for($case=1;$case -le $counts[$batch-1];$case++) {
            $id='TC-006-B{0:00}-{1:00}' -f $batch,$case; $expected.Add($id)
            $pattern=if($batch -eq 1){ 'b01_tc006_0'+$case }elseif($batch -in 7,9,10){$id}else{ 'b{0:00}_{1:00}' -f $batch,$case }
            if($batch -eq 1 -and $case -ge 3) { $path='tests/scripts/run-rust-tests.ps1';$test='B01-CHECK report controls and B10-03 executable wrapper controls' }
            else { Assert-True ($source -match [regex]::Escape($pattern)) "Missing named implementation for $id"; $path=$paths[$batch-1];$test=$pattern }
            $status='mapping only; consult actual named outputs and analyst assessment for coverage/result'
            $rows.Add(@{Id=$id;Path=$path;Test=$test;Status=$status})
        }
    }
    Assert-Equal $rows.Count 67; Assert-CaseCoverage $rows $expected.ToArray()
    Assert-Throws { Assert-CaseCoverage @($rows | Select-Object -Skip 1) $expected.ToArray() } 'Missing/unmapped IDs'
    $manual=@(1..10 | ForEach-Object {@{Id=('MAN-006-{0:00}' -f $_);Status='pending user evidence'}})
    Assert-Equal $manual.Count 10
    $dir=Join-Path $script:Repository '.build/TZ-006-B10'; New-Item -ItemType Directory -Path $dir -Force | Out-Null
    @{Automated=$rows.ToArray();Manual=$manual;Limitations=@('Mapping is not execution evidence or proof of substantive coverage. Collect actual suite outputs separately.','Manual status pending means no user evidence supplied to this test. Native route, live GitHub and clean execution need separate evidence.')} | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath "$dir/evidence-map.json"
}
