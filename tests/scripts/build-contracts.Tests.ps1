Add-ContractCase TC-006-B09-01 'exact defaults and overrides, independent fixtures and immutable manifests' {
    $f=New-ContractFixture
    Invoke-ContractFixture $f {
        param($f)
        . "$($f.Root)/scripts/version.ps1"
        $manifest=Join-Path $f.Root 'package.json'
        $before=[Convert]::ToBase64String([IO.File]::ReadAllBytes($manifest))
        $processEnvironment=[Environment]::GetEnvironmentVariables('Process')
        $hadRun=$processEnvironment.Contains('GITHUB_RUN_NUMBER')
        $oldRun=[Environment]::GetEnvironmentVariable('GITHUB_RUN_NUMBER','Process')
        function Assert-ExactVersion($Output, [string]$Expected, [string]$Label) {
            Assert-Equal @($Output).Count 1 "$Label scalar output"
            Assert-True ($Output[0] -is [string]) "$Label string output"
            Assert-Equal $Output[0] $Expected $Label
        }
        try {
            foreach ($run in @($null,'0','41','65536')) {
                [Environment]::SetEnvironmentVariable('GITHUB_RUN_NUMBER',$run,'Process')
                foreach ($read in 1..2) {
                    Assert-ExactVersion @(Get-ReleaseVersion) '0.1.1' "default run=$run read=$read"
                }
                Assert-ExactVersion @(Get-ReleaseVersion -Version '') '0.1.1' "empty override run=$run"
                Assert-Equal ([Convert]::ToBase64String([IO.File]::ReadAllBytes($manifest))) $before "default manifest run=$run"
            }
            [Environment]::SetEnvironmentVariable('GITHUB_RUN_NUMBER','41','Process')
            foreach ($version in '1.0.0','1.2.3','0.0.0','65535.0.0','0.65535.0','0.0.65535','65535.65535.65535') {
                foreach ($read in 1..2) {
                    Assert-ExactVersion @(Get-ReleaseVersion -Version $version) $version "override=$version read=$read"
                }
                Assert-ExactVersion @(Get-ReleaseVersion) '0.1.1' "default after override=$version"
                Assert-Equal ([Convert]::ToBase64String([IO.File]::ReadAllBytes($manifest))) $before "override manifest=$version"
            }
            $second=New-ContractFixture
            Invoke-ContractFixture $second {
                param($second)
                [IO.File]::WriteAllText("$($second.Root)/package.json",'{"version":"2.3.4"}')
                $secondBefore=[Convert]::ToBase64String([IO.File]::ReadAllBytes("$($second.Root)/package.json"))
                . "$($second.Root)/scripts/version.ps1"
                foreach ($read in 1..2) {
                    Assert-ExactVersion @(Get-ReleaseVersion) '2.3.4' "second fixture read=$read"
                    Assert-Equal ([Convert]::ToBase64String([IO.File]::ReadAllBytes("$($second.Root)/package.json"))) $secondBefore 'second fixture manifest'
                }
            }
            Assert-Equal ([Convert]::ToBase64String([IO.File]::ReadAllBytes($manifest))) $before 'first fixture after second fixture'
        } finally {
            if ($hadRun) { [Environment]::SetEnvironmentVariable('GITHUB_RUN_NUMBER',$oldRun,'Process') }
            else { [Environment]::SetEnvironmentVariable('GITHUB_RUN_NUMBER',$null,'Process') }
        }
    }
    # Application fields track package.json, so the contract also applies to future releases.
    $package=Get-Content -Raw (Join-Path $script:Repository 'package.json') | ConvertFrom-Json -AsHashtable
    $lock=Get-Content -Raw (Join-Path $script:Repository 'package-lock.json') | ConvertFrom-Json -AsHashtable
    $tauri=Get-Content -Raw (Join-Path $script:Repository 'src-tauri/tauri.conf.json') | ConvertFrom-Json -AsHashtable
    Assert-Equal $lock.version $package.version 'npm lock version'
    Assert-Equal $lock.packages[''].version $package.version 'npm root package version'
    Assert-Equal $tauri.version $package.version 'Tauri version'
    $cargo=Get-Content -Raw (Join-Path $script:Repository 'src-tauri/Cargo.toml')
    $cargoPackage=[regex]::Match($cargo,'(?ms)^\[package\]\s*\r?\n(?<body>.*?)(?=^\[|\z)')
    Assert-True $cargoPackage.Success 'Cargo package section missing'
    $cargoVersions=[regex]::Matches($cargoPackage.Groups['body'].Value,'(?m)^version\s*=\s*"([^"]+)"\s*\r?$')
    Assert-Equal $cargoVersions.Count 1 'Cargo application version count'
    Assert-Equal $cargoVersions[0].Groups[1].Value $package.version 'Cargo application version'
    $cargoLock=Get-Content -Raw (Join-Path $script:Repository 'src-tauri/Cargo.lock')
    $entries=@([regex]::Split($cargoLock,'(?m)^\[\[package\]\]\s*\r?$') | Where-Object {$_ -match '(?m)^name = "timezone-switch"\r?$'})
    Assert-Equal $entries.Count 1 'Cargo lock application count'
    $lockVersions=[regex]::Matches($entries[0],'(?m)^version = "([^"]+)"\r?$')
    Assert-Equal $lockVersions.Count 1 'Cargo lock application version count'
    Assert-Equal $lockVersions[0].Groups[1].Value $package.version 'Cargo lock application version'
}
Add-ContractCase TC-006-B09-02 'malformed versions and four independent resource mismatches' {
    $f=New-ContractFixture
    Invoke-ContractFixture $f {
        param($f)
        . "$($f.Root)/scripts/version.ps1"
        $format='\A'+[regex]::Escape('Expected MAJOR.MINOR.PATCH without leading zeros.')+'\z'
        $range='\A'+[regex]::Escape('Version exceeds the Windows file version limit. Review the release numbering scheme.')+'\z'
        foreach ($version in @('1.0','1.0.0.0','01.0.0','1.00.0','1.0.01','-1.0.0','1.0.0-beta','1.0.x','100000.0.0',"1.0.0`n")) {
            try { Assert-Throws { Get-ReleaseVersion -Version $version } $format }
            catch { throw "Format row $(ConvertTo-Json -InputObject $version -Compress): $_" }
        }
        foreach ($version in '65536.0.0','0.65536.0','0.0.65536') {
            try { Assert-Throws { Get-ReleaseVersion -Version $version } $range }
            catch { throw "Range row ${version}: $_" }
        }
        $resourceInfo=$null
        function Get-Item {
            param($LiteralPath)
            Assert-Equal $LiteralPath 'fixture.exe' 'Resource double escaped fixture'
            [pscustomobject]@{VersionInfo=$resourceInfo}
        }
        foreach ($field in 'FileVersion','ProductVersion','FileVersionRaw','ProductVersionRaw') {
            $resourceInfo=[pscustomobject]@{FileVersion='1.0.0';ProductVersion='1.0.0';FileVersionRaw=[version]'1.0.0.0';ProductVersionRaw=[version]'1.0.0.0'}
            Assert-Equal @(Assert-ReleaseVersion 'fixture.exe' '1.0.0').Count 0 "$field matching control"
            $resourceInfo.$field=if ($field -like '*Raw') {[version]'1.0.0.1'} else {'1.0.1'}
            try { Assert-Throws { Assert-ReleaseVersion 'fixture.exe' '1.0.0' } ('\A'+[regex]::Escape('Unexpected Windows version in fixture.exe. Expected 1.0.0, found ')+'.*\z') }
            catch { throw "Resource mismatch ${field}: $_" }
            Write-Output "Resource control ${field}: matching accepted; independent mismatch rejected"
        }
    }
}
foreach ($fault in 'loader-hash','missing-tool','metadata','npm','objdump','external-loader','resource') {
    Add-ContractCase TC-006-B09-03 "build failure boundary: $fault" ({
        param($fault)
        $f=New-ContractFixture $fault; $beforeLocation=(Get-Location).Path; $beforeToolchain=$env:RUSTUP_TOOLCHAIN
        Invoke-ContractFixture $f {
            param($f)
            Remove-Item -LiteralPath "$($f.Root)/dist-native/0.1.42/TimezoneSwitch.exe"
            $inside=(Get-Location).Path; $toolchain=$env:RUSTUP_TOOLCHAIN
            $errors=@{'loader-hash'='Unexpected WebView2';'missing-tool'='missing gcc';metadata='Cargo metadata';npm='Tauri build';objdump='External loader';'external-loader'='External loader';resource='Unexpected Windows version'}
            Assert-Throws { & "$($f.Root)/scripts/build.ps1" -Version '0.1.42' } $errors[$f.Fault]
            Assert-Equal (Get-Location).Path $inside; Assert-Equal $env:RUSTUP_TOOLCHAIN $toolchain
            Assert-True (!(Test-Path -LiteralPath "$($f.Root)/dist-native/0.1.42/TimezoneSwitch.exe")) 'Unverified portable was exposed'
            $names=@($f.Ledger | ForEach-Object Name)
            if ($f.Fault -in 'loader-hash','missing-tool','metadata') { Assert-True ('npm' -notin $names) 'Build ran after prerequisite failure' }
            if ($f.Fault -eq 'npm') { Assert-True ('objdump' -notin $names) 'Import validation ran after build failure' }
        }
        Assert-Equal (Get-Location).Path $beforeLocation; Assert-Equal $env:RUSTUP_TOOLCHAIN $beforeToolchain
    }) $fault
}
Add-ContractCase TC-006-B09-04 'real scripts successful locked build, archive hashes and extracted payload' {
    $f=New-ContractFixture
    Invoke-ContractFixture $f {
        param($f)
        Copy-VerifiedToolArchives $f
        $output=@(& "$($f.Root)/scripts/build.ps1" -Version '0.1.42')
        Assert-True ($output -match 'Portable:') 'Portable success missing'
        $metadata=@($f.Ledger | Where-Object Name -eq cargo)[0]
        Assert-Equal $metadata.Args @('metadata','--locked','--format-version','1','--manifest-path','src-tauri/Cargo.toml','--filter-platform','x86_64-pc-windows-gnu')
        $npm=@($f.Ledger | Where-Object Name -eq npm)[0]
        # PowerShell function dispatch consumes the first -- separator; independently
        # assert the actual parsed command preserves both native separators.
        Assert-Equal $npm.Args @('run','tauri','build','--no-bundle','--ci','--config',(Join-Path $f.Root 'src-tauri/runtime/release.json'),'--','--locked')
        $ast=Get-ScriptAst "$($f.Root)/scripts/build.ps1"
        $command=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'npm.cmd'},$true))[0]
        Assert-Equal @($command.CommandElements | ForEach-Object {$_.Extent.Text}) @('npm.cmd','run','tauri','build','--','--no-bundle','--ci','--config','"$config"','--','--locked')
        Assert-Equal (Get-Content -Raw "$($f.Root)/src-tauri/runtime/release.json" | ConvertFrom-Json).version '0.1.42'
        Assert-Equal (Get-FileHash "$($f.Root)/src-tauri/runtime/WebView2Loader.dll").Hash '86545B66CDB0603BC26B626FB9AD610CB6E71F28D468F5EA66DF23B03DDA96D5'
        $output=@(& "$($f.Root)/scripts/build-installer.ps1" -Version '0.1.42' -Tools "$($f.Root)/tools")
        Assert-True ([bool]($output -match 'Verified payload:')) 'Payload verification missing'
        $compile=@($f.Ledger | Where-Object { $_.Name -eq 'compiler' -and $_.Args -contains '/NOCD' })[0]
        Assert-True ($compile.Args -contains '/DVERSION=0.1.42') 'Installer version omitted'
        Assert-True ($compile.Args -contains "/DROOT=$($f.Root)") 'Installer root omitted'
        $extracted=@(Get-ChildItem -LiteralPath "$($f.Root)/tools" -Filter TimezoneSwitch.exe -File -Recurse)
        Assert-Equal $extracted.Count 1
        Assert-Equal (Get-FileHash $extracted[0].FullName).Hash (Get-FileHash "$($f.Root)/dist-native/0.1.42/TimezoneSwitch.exe").Hash
    }
}
foreach ($fault in 'archive-corrupt','tar','full-unpack','nsis-unpack','compiler-version','compiler','extract','zero-payload','two-payload','payload-hash','setup-version') {
    $body={
        param($fault)
        $f=New-ContractFixture $fault
        Invoke-ContractFixture $f {
            param($f)
            Copy-VerifiedToolArchives $f
            if ($f.Fault -eq 'archive-corrupt') { [IO.File]::WriteAllText("$($f.Root)/tools/7zip-bin.tgz",'corrupt') }
            $errors=@{'archive-corrupt'='Checksum mismatch for 7zip-bin.tgz';tar='7-Zip unpack failed';'full-unpack'='7-Zip CLI unpack failed';'nsis-unpack'='NSIS unpack failed';'compiler-version'='NSIS compiler unavailable';compiler='NSIS compilation failed';extract='Installer extraction failed';'zero-payload'='Embedded payload did not match';'two-payload'='Embedded payload did not match';'payload-hash'='Embedded payload did not match';'setup-version'='Unexpected Windows version'}
            Assert-Throws { & "$($f.Root)/scripts/build-installer.ps1" -Version '0.1.42' -Tools "$($f.Root)/tools" } $errors[$f.Fault]
            if ($f.Fault -eq 'archive-corrupt') { Assert-Equal $f.Ledger.Count 1 } # only initial resource check, no tool execution
        }
    }
    Add-ContractCase TC-006-B09-05 "packaging failure boundary: $fault" $body $fault
}
Add-ContractCase TC-006-B09-06 'smoke actual success, exit2 and timeout with only AST-identified process boundary substituted' {
    $ast=Get-ScriptAst (Join-Path $script:Repository 'scripts/smoke.ps1')
    $calls=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.InvokeMemberExpressionAst]},$true))
    $start=@($calls | Where-Object { $_.Expression.Extent.Text -eq '[Diagnostics.Process]' -and $_.Member.Value -eq 'Start' })
    Assert-Equal $start.Count 1
    Assert-Equal $start[0].Arguments[0].Extent.Text '$probe'
    $construct=@($calls | Where-Object { $_.Expression.Extent.Text -eq '[Diagnostics.ProcessStartInfo]' })
    Assert-Equal $construct.Count 1
    Assert-Equal $construct[0].Arguments[1].Value '--read-only-smoke'
    $assign=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.AssignmentStatementAst]},$true))
    $environment=@($assign | Where-Object {$_.Left.Extent.Text -like '$probe.Environment*'})
    Assert-Equal $environment.Count 4
    Assert-True ([bool]($environment | Where-Object {$_.Left.Extent.Text -eq '$probe.Environment[''PATH'']' -and $_.Right.Extent.Text -eq '"$env:SystemRoot\System32;$env:SystemRoot"'})) 'PATH not isolated'
    Assert-True ([bool]($environment | Where-Object {$_.Left.Extent.Text -eq '$probe.Environment[''TEMP'']' -and $_.Right.Extent.Text -eq '$cache.FullName'})) 'TEMP not isolated'
    Assert-True ([bool]($environment | Where-Object {$_.Left.Extent.Text -eq '$probe.Environment[''TMP'']' -and $_.Right.Extent.Text -eq '$cache.FullName'})) 'TMP not isolated'
    # Execute the actual copied script, substituting only this verified static
    # process-start expression. No smoke decision or environment setup is replaced.
    foreach ($fault in 'smoke-ok','smoke-exit2','smoke-timeout') {
        $f=New-ContractFixture $fault
        Invoke-ContractFixture $f {
            param($f)
            $path=Join-Path $f.Root 'scripts/smoke.ps1'
            $source=[IO.File]::ReadAllText($path)
            $parsed=Get-ScriptAst $path
            $starts=@($parsed.FindAll({param($n) $n -is [Management.Automation.Language.InvokeMemberExpressionAst] -and $n.Static -and $n.Member.Value -eq 'Start'},$true))
            Assert-Equal $starts.Count 1
            Assert-Equal $starts[0].Expression.Extent.Text '[Diagnostics.Process]'
            Assert-Equal $starts[0].Arguments.Count 1
            Assert-Equal $starts[0].Arguments[0].Extent.Text '$probe'
            $site=$starts[0].Extent
            $replacement='(Invoke-FakeSmokeStart $probe)'
            $rewritten=$source.Substring(0,$site.StartOffset)+$replacement+$source.Substring($site.EndOffset)
            [IO.File]::WriteAllText($path,$rewritten)
            Assert-Equal ($rewritten.Substring(0,$site.StartOffset)) ($source.Substring(0,$site.StartOffset))
            Assert-Equal ($rewritten.Substring($site.StartOffset+$replacement.Length)) ($source.Substring($site.EndOffset))
            function Invoke-FakeSmokeStart($probe) {
                Add-FakeCall smoke-start @($probe.FileName,$probe.Arguments)
                Assert-Equal $probe.Arguments '--read-only-smoke'
                Assert-True (!$probe.UseShellExecute) 'Shell execution enabled'
                $smokeRoot=[IO.Path]::GetFullPath((Join-Path $f.Root '.build/smoke'))+'\'
                Assert-True ($probe.FileName.StartsWith($smokeRoot,[StringComparison]::OrdinalIgnoreCase)) 'Probe outside owned fixture'
                Assert-Equal $probe.WorkingDirectory (Split-Path $probe.FileName)
                Assert-Equal $probe.Environment['PATH'] "$env:SystemRoot\System32;$env:SystemRoot"
                Assert-Equal $probe.Environment['TEMP'] $probe.Environment['TMP']
                Assert-True ($probe.Environment['TEMP'].StartsWith($smokeRoot,[StringComparison]::OrdinalIgnoreCase)) 'TEMP outside owned fixture'
                Assert-Equal $probe.Environment['WEBVIEW2_USER_DATA_FOLDER'] (Join-Path $probe.Environment['TEMP'] 'webview')
                $fake=[pscustomobject]@{ ExitCode=$(if ($f.Fault -eq 'smoke-exit2') {2} else {0}); Timeout=($f.Fault -eq 'smoke-timeout'); Waited=$false }
                $fake | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { param($ms) Assert-Equal $ms 60000; $this.Waited=$true; Add-FakeCall smoke-wait @($ms); return !$this.Timeout }
                return $fake
            }
            function Stop-Process { throw 'User process termination forbidden' }
            $unrelated=[pscustomobject]@{Id=987654;Running=$true}
            if ($f.Fault -eq 'smoke-ok') {
                $output=@(& $path -Version '0.1.42'); Assert-True ([bool]($output -match 'Validated 0.1.42')) 'Premature/missing smoke success'
            } else {
                Assert-Throws { & $path -Version '0.1.42' } $(if ($f.Fault -eq 'smoke-timeout') {'timed out'} else {'exit code 2'})
            }
            Assert-Equal @($f.Ledger | Where-Object Name -eq smoke-start).Count 1
            Assert-Equal @($f.Ledger | Where-Object Name -eq smoke-wait).Count 1
            Assert-True $unrelated.Running 'Unrelated process record changed'
        }
    }
}
