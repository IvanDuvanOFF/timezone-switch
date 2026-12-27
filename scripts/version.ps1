# Windows version resources contain unsigned 16-bit components.
function Get-ReleaseVersion {
    param([string]$Version, [long]$RunNumber = 0)
    if (!$Version) {
        $Version = (Get-Content -Raw (Join-Path $PSScriptRoot '../package.json') | ConvertFrom-Json).version
    }
    if ($Version -cnotmatch '^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z' -or
        $RunNumber -lt 0 -or $RunNumber -gt 65535) {
        throw 'Expected MAJOR.MINOR.PATCH and a nonnegative run number.'
    }
    $base = [version]$Version
    $patch = $base.Build + $RunNumber
    if ($base.Major -gt 65535 -or $base.Minor -gt 65535 -or $patch -gt 65535) {
        throw 'Version exceeds the Windows file version limit. Review the release numbering scheme.'
    }
    return "$($base.Major).$($base.Minor).$patch"
}

function Assert-ReleaseVersion {
    param([string]$Path, [string]$Version)
    $info = (Get-Item -LiteralPath $Path -ErrorAction Stop).VersionInfo
    if ($info.FileVersion -ne $Version -or $info.ProductVersion -ne $Version -or
        $info.FileVersionRaw.ToString() -ne "$Version.0" -or $info.ProductVersionRaw.ToString() -ne "$Version.0") {
        throw "Unexpected Windows version in $Path. Expected $Version, found $($info.FileVersion)."
    }
}
