[CmdletBinding()]
param([ValidateSet('B09','B10')][string]$Batch, [string]$Filter = '')
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
. "$PSScriptRoot/support.ps1"
if (!$Batch -or $Batch -eq 'B09') { . "$PSScriptRoot/build-contracts.Tests.ps1" }
if (!$Batch -or $Batch -eq 'B10') {
    $workflowSuite=Join-Path $PSScriptRoot 'workflows.Tests.ps1'
    if (Test-Path -LiteralPath $workflowSuite) { . $workflowSuite }
    else { throw 'Required B10 suite missing' }
}
$required=if ($Batch) {@($Batch)} else {@('B09','B10')}
foreach($suite in $required) {
    $count=@($script:ContractCases | Where-Object {$_.Id -like "TC-006-$suite-*"}).Count
    if($count -eq 0) { [Console]::Error.WriteLine("Zero contract tests discovered in required suite $suite"); exit 1 }
}
$cases=@($script:ContractCases | Where-Object { !$Filter -or $_.Id -like $Filter -or $_.Name -like $Filter })
if ($cases.Count -eq 0) { [Console]::Error.WriteLine('Zero contract tests discovered'); exit 1 }
$passed=0; $failed=0; $blocked=0
foreach ($case in $cases) {
    try { & $case.Body $case.Context; $passed++; Write-Output "PASS $($case.Id) $($case.Name)" }
    catch {
        if ($_.Exception.Message -like 'BLOCKED:*') { $blocked++; Write-Output "BLOCKED $($case.Id) $($_.Exception.Message)" }
        else { $failed++; Write-Output "FAIL $($case.Id) $($case.Name): $_" }
    }
}
Write-Output "Contract results: $passed passed; $failed failed; $blocked blocked; $($cases.Count) discovered"
if ($failed -gt 0 -or $blocked -gt 0) { exit 1 }
exit 0
