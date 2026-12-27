[CmdletBinding()]
param([string]$Version, [string]$Tools)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
. "$PSScriptRoot/version.ps1"
$Version = Get-ReleaseVersion -Version $Version
if (!$Tools) { $Tools = Join-Path $root '.build/installer' }
$release = Join-Path $root "dist-native/$Version"
$payload = Join-Path $release 'TimezoneSwitch.exe'
$setup = Join-Path $release "TimezoneSwitch-$Version-Setup.exe"
Assert-ReleaseVersion $payload $Version
$expected = (Get-FileHash -LiteralPath $payload).Hash
New-Item -ItemType Directory -Force -Path $Tools | Out-Null
$Tools = (Resolve-Path -LiteralPath $Tools).Path

function Get-VerifiedArchive([string]$Uri, [string]$Name, [string]$Sha512) {
    $file = Join-Path $Tools $Name
    if (!(Test-Path -LiteralPath $file)) {
        Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $file
    }
    $digest = [Security.Cryptography.SHA512]::Create()
    try {
        $actual = [Convert]::ToBase64String($digest.ComputeHash([IO.File]::ReadAllBytes($file)))
    } finally {
        $digest.Dispose()
    }
    if ($actual -cne $Sha512) { throw "Checksum mismatch for $Name" }
    return $file
}

# Integrity values from npm's 7zip-bin@5.2.0 metadata and app-builder-lib@24.13.3 nsisUtil.js.
$zipArchive = Get-VerifiedArchive 'https://registry.npmjs.org/7zip-bin/-/7zip-bin-5.2.0.tgz' '7zip-bin.tgz' 'ukTPVhqG4jNzMro2qA9HSCSSVJN3aN7tlb+hfqYCt3ER0yWroeA2VR38MNrOHLQ/cVj+DaIMad0kFCtWWowh/A=='
$nsisArchive = Get-VerifiedArchive 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z' 'nsis.7z' 'VKMiizYdmNdJOWpRGz4trl4lD++BvYP2irAXpMilheUP0pc93iKlWAoP843Vlraj8YG19CVn0j+dCo/hURz9+Q=='

# Fresh directories keep stale compiler plug-ins and extraction results out of verification.
$work = Join-Path $Tools ([Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
tar.exe -xzf $zipArchive -C $work package/win/x64/7za.exe
if ($LASTEXITCODE) { throw '7-Zip unpack failed' }
$zip = Join-Path $work 'package\win\x64\7za.exe'
# 7za lacks the NSIS reader. Extract the full CLI without running its installer.
# The 25.01 x64 distribution was cross-checked against the Microsoft WinGet manifest.
$full = Get-VerifiedArchive 'https://www.7-zip.org/a/7z2501-x64.exe' '7z2501-x64.exe' 'RMfCtoM4P4VV+dhCA5HBGORjHriLsdXoyntuJ1BWiml0k1Ce66b3WN8agsK3YpgmHGcjMaIrDX89RIeuBd7fxg=='
& $zip x $full "-o$work\full" 7z.exe 7z.dll -y -bso0
if ($LASTEXITCODE) { throw '7-Zip CLI unpack failed' }
$zip = Join-Path $work 'full\7z.exe'
& $zip x $nsisArchive "-o$work\nsis" -y -bso0
if ($LASTEXITCODE) { throw 'NSIS unpack failed' }
$compiler = Join-Path $work 'nsis\Bin\makensis.exe'
& $compiler /VERSION
if ($LASTEXITCODE) { throw 'NSIS compiler unavailable' }
& $compiler /NOCD /NOCONFIG /INPUTCHARSET UTF8 /V3 "/DROOT=$root" "/DVERSION=$Version" (Join-Path $root 'installer\setup.nsi')
if ($LASTEXITCODE) { throw 'NSIS compilation failed' }
Assert-ReleaseVersion $setup $Version
& $zip x $setup "-o$work\verify" -y -bso0
if ($LASTEXITCODE) { throw 'Installer extraction failed' }
$files = @(Get-ChildItem -LiteralPath "$work\verify" -Filter TimezoneSwitch.exe -File -Recurse)
if ($files.Count -ne 1 -or (Get-FileHash $files[0].FullName).Hash -ne $expected) {
    throw 'Embedded payload did not match the current portable executable.'
}
Write-Output "Verified payload: $expected"
Write-Output "Inspection directory: $work\verify"
Write-Output "Installer SHA256: $((Get-FileHash $setup).Hash)"
Write-Output "Installer: $setup"
