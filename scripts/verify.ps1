#!/usr/bin/env pwsh

<#
.SYNOPSIS
    本地与 CI 共用的验证入口。默认完整回归，-Fast 用于本地快速检查。

.PARAMETER Fast
    跑静态检查、后端还原、构建、风格检查和单元测试；有前端时另跑 lint，
    有本地身份时另查 E2E 用例登记。使用已有的 node_modules，不需要 Docker。

.PARAMETER Part
    只跑 Backend（含静态检查）、Frontend 或 Static。默认 All，包含适用的端到端。
    用 -Part Backend -Fast 编译集成测试项目，只执行单元测试。

.PARAMETER List
    输出 full 和 fast 两种模式的步骤清单，不执行。

.PARAMETER ChangedBase
    以该提交到 HEAD 的改动选择步骤。无法取得基准时执行完整范围。

.PARAMETER ChangedPaths
    与 -List 一起使用，直接查看这些路径会选择哪些步骤。
#>
param(
    [switch]$Fast,
    [switch]$List,
    [string]$ChangedBase,
    [string[]]$ChangedPaths,
    [ValidateSet('All', 'Backend', 'Frontend', 'Static')]
    [string]$Part = 'All'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = if ($IsWindows) { 'py' } else { 'python3' }
$reportDir = Join-Path $root 'test-reports'

# 单位为毫秒。项目在这里修改警告阈值。
$slowTestThresholds = [ordered]@{ Unit = 300; Integration = 5000; E2E = 15000 }

function Step(
    [string]$Name, [string]$Directory, [string]$Command, [string[]]$Arguments,
    [switch]$Fast, [string]$Scope = 'Static', [switch]$RequiredForE2E, [string]$Report
) {
    [PSCustomObject]@{
        Name = $Name; Directory = $Directory; Command = $Command; Arguments = $Arguments
        Fast = [bool]$Fast; Scope = $Scope; RequiredForE2E = [bool]$RequiredForE2E; Report = $Report
    }
}

function Get-ChangedPaths([string]$Base) {
    Push-Location -LiteralPath $root
    try {
        git cat-file -e "${Base}^{commit}" 2>$null
        if ($LASTEXITCODE -ne 0) {
            git fetch --no-tags --depth=1 origin $Base 2>$null | Out-Null
        }
        $paths = @(git -c core.quotePath=false diff --no-renames --name-only "${Base}..HEAD" -- 2>$null)
        if ($LASTEXITCODE -eq 0) { return ,$paths }
        Write-Warning 'Cannot determine the changed paths. Running full verification.'
        return $null
    }
    finally {
        Pop-Location
    }
}

function Get-Scopes([string[]]$Paths) {
    foreach ($path in $Paths) {
        switch -Wildcard ($path) {
            '*.md' { break }
            'docs/*' { break }
            'backend/*' { 'Backend'; break }
            'frontend/*' { 'Frontend'; break }
            default { return 'All' }
        }
    }
}

function Get-SelectedSteps([bool]$FastMode) {
    $runE2E = $Part -eq 'All' -and $hasE2E -and ($runBackend -or $runFrontend)
    foreach ($step in $steps) {
        if ($FastMode -and -not $step.Fast) { continue }
        if ($runE2E -and -not $FastMode -and $step.RequiredForE2E) { $step; continue }
        switch ($step.Scope) {
            'Static' { if ($Part -ne 'Frontend') { $step } }
            'Backend' { if ($runBackend) { $step } }
            'Frontend' { if ($runFrontend) { $step } }
            'E2EAdmission' { if ($runE2E -or $runFrontend) { $step } }
            'E2E' { if ($runE2E) { $step } }
        }
    }
}

function Show-SlowestTests {
    $rows = foreach ($file in Get-ChildItem -LiteralPath $reportDir -Filter '*.xml') {
        $layer = switch -Wildcard ($file.Name) {
            'unit-*' { 'Unit' }
            'integration-*' { 'Integration' }
            'e2e.xml' { 'E2E' }
        }
        if (-not $layer) { continue }
        $report = [xml](Get-Content -LiteralPath $file.FullName -Raw)
        foreach ($case in $report.SelectNodes('//testcase[@time and not(skipped)]')) {
            $ms = 1000 * [double]::Parse($case.time, [Globalization.CultureInfo]::InvariantCulture)
            [PSCustomObject]@{ Layer = $layer; Milliseconds = $ms; Name = "$($case.classname) :: $($case.name)" }
        }
    }
    foreach ($layer in $slowTestThresholds.Keys) {
        $tests = @($rows | Where-Object Layer -eq $layer)
        if ($tests.Count -eq 0) { continue }
        $threshold = $slowTestThresholds[$layer]
        Write-Host "Slowest $layer tests (warning above $threshold ms):"
        foreach ($test in $tests | Sort-Object Milliseconds -Descending | Select-Object -First 5) {
            $line = '  {0:F1} ms  {1}' -f $test.Milliseconds, $test.Name
            if ($test.Milliseconds -gt $threshold) { Write-Warning $line }
            else { Write-Host $line }
        }
        $slow = @($tests | Where-Object Milliseconds -gt $threshold).Count
        if ($slow -gt 5) { Write-Warning "$slow $layer tests exceeded $threshold ms. See the JUnit reports." }
    }
}

$paths = if ($List -and $PSBoundParameters.ContainsKey('ChangedPaths')) { ,$ChangedPaths }
         elseif ($ChangedBase) { Get-ChangedPaths $ChangedBase }
$scopes = @(Get-Scopes $paths)
$all = $null -eq $paths -or 'All' -in $scopes
$runBackend = $Part -in ('All', 'Backend') -and ($all -or 'Backend' -in $scopes)
$runFrontend = $Part -in ('All', 'Frontend') -and ($all -or 'Frontend' -in $scopes)
$hasE2E = $false
$hasE2E = $true

$steps = [Collections.Generic.List[object]]::new()
$steps.Add((Step 'check-error-codes' '.' $python @('scripts/check-error-codes.py') -Fast))
$steps.Add((Step 'check-i18n' '.' $python @('scripts/check-i18n.py') -Fast))
$steps.Add((Step 'check-operation-action-i18n' '.' $python @('scripts/check-operation-action-i18n.py') -Fast))
$steps.Add((Step 'check-test-names' '.' $python @('scripts/check-test-names.py') -Fast))
$steps.Add((Step 'check-test-diagnostics' '.' $python @('scripts/check-test-diagnostics.py') -Fast))
$steps.Add((Step 'check-setting-group-icons' '.' $python @('scripts/check-setting-group-icons.py') -Fast))
$steps.Add((Step 'backend-restore' 'backend' 'dotnet' @('restore', 'AiRelay.sln') -Fast -Scope Backend -RequiredForE2E))
$steps.Add((Step 'backend-build' 'backend' 'dotnet' @('build', 'AiRelay.sln', '-c', 'Release', '--no-restore', '-p:TreatWarningsAsErrors=true') -Fast -Scope Backend -RequiredForE2E))
# IDE0001/IDE0002（可简化的全名）构建期不执行，只在这里用官方 dotnet format 核对
$steps.Add((Step 'backend-format' 'backend' 'dotnet' @('format', 'style', 'AiRelay.sln', '--verify-no-changes', '--no-restore', '--diagnostics', 'IDE0001', 'IDE0002') -Fast -Scope Backend))
if ($Part -in ('All', 'Backend')) {
    # 单元测试先于集成测试：新增测试项目自动纳入。
    $testProjects = @(
        Get-ChildItem -LiteralPath (Join-Path $root 'backend/tests') -Filter '*.csproj' -Recurse |
            Where-Object { $_.FullName -notmatch '[\\/](bin|obj)[\\/]' } |
            Sort-Object @{ Expression = { $_.BaseName -notlike '*.UnitTests' } }, BaseName
    )
    if ($testProjects.Count -eq 0) { throw 'No test project found under backend/tests.' }
    foreach ($project in $testProjects) {
        $relative = [IO.Path]::GetRelativePath((Join-Path $root 'backend'), $project.FullName).Replace('\', '/')
        $isUnit = $project.BaseName -like '*.UnitTests'
        $layer = if ($isUnit) { 'unit' } else { 'integration' }
        $report = Join-Path $reportDir "$layer-$($project.BaseName).xml"
        $arguments = @('test', $relative, '-c', 'Release', '--no-build', '--logger', "junit;LogFilePath=$report",
            '--', 'RunConfiguration.TreatNoTestsAsError=true')
        $steps.Add((Step "backend-test:$($project.BaseName)" 'backend' 'dotnet' $arguments -Fast:$isUnit -Scope Backend -Report $report))
    }
}
$steps.Add((Step 'frontend-install' 'frontend' 'npm' @('ci', '--no-audit') -Scope Frontend -RequiredForE2E))
$steps.Add((Step 'check-e2e-admission' 'frontend' 'node' @('scripts/check-e2e-admission.mjs') -Fast -Scope E2EAdmission))
$browserInstall = @('exec', '--', 'playwright', 'install', 'chromium')
if ($env:VERIFY_INSTALL_BROWSER_DEPS -eq '1') { $browserInstall += '--with-deps' }
$steps.Add((Step 'frontend-browser-install' 'frontend' 'npm' $browserInstall -Scope Frontend -RequiredForE2E))
$steps.Add((Step 'frontend-lint' 'frontend' 'npm' @('run', 'lint') -Fast -Scope Frontend))
$steps.Add((Step 'frontend-test' 'frontend' 'npm' @('test', '--', '--watch=false', '--reporters=default', '--reporters=junit', '--output-file=../test-reports/unit-frontend.xml') -Scope Frontend -Report (Join-Path $reportDir 'unit-frontend.xml')))
$steps.Add((Step 'frontend-build' 'frontend' 'npm' @('run', 'build') -Scope Frontend -RequiredForE2E))
$steps.Add((Step 'frontend-e2e' 'frontend' 'npm' @('run', 'e2e') -Scope E2E -Report (Join-Path $reportDir 'e2e.xml')))

if ($List) {
    foreach ($mode in @('full', 'fast')) {
        foreach ($step in Get-SelectedSteps ($mode -eq 'fast')) {
            "{0}`t{1}`t{2}`t{3} {4}" -f $mode, $step.Name, $step.Directory, $step.Command, ($step.Arguments -join ' ')
        }
    }
    exit 0
}

$started = [Diagnostics.Stopwatch]::StartNew()
if (Test-Path -LiteralPath $reportDir) { Remove-Item -LiteralPath $reportDir -Recurse -Force }
New-Item -ItemType Directory -Path $reportDir | Out-Null
$selected = @(Get-SelectedSteps ([bool]$Fast))
if ($Fast -and ($selected.Directory -contains 'frontend') -and -not (Test-Path -LiteralPath (Join-Path $root 'frontend/node_modules') -PathType Container)) {
    Write-Host "-Fast needs installed frontend dependencies: run 'npm ci' in frontend/ first, or run the full verification." -ForegroundColor Red
    exit 1
}

$timings = [ordered]@{}
try {
    foreach ($step in $selected) {
        Write-Host "==> [$($step.Name)] $($step.Command) $($step.Arguments -join ' ')" -ForegroundColor Cyan
        $elapsed = [Diagnostics.Stopwatch]::StartNew()
        Push-Location -LiteralPath (Join-Path $root $step.Directory)
        try {
            # E2E 在独立数据库中部署新宿主，密钥只供这次进程树使用。
            if ($step.Name -eq 'frontend-e2e') {
                $env:Encryption__Key = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
            }
            & $step.Command @($step.Arguments)
            $exitCode = $LASTEXITCODE
        }
        finally {
            Pop-Location
            $timings[$step.Name] = $elapsed.Elapsed
            Write-Host ('<== [{0}] {1:F2} s' -f $step.Name, $elapsed.Elapsed.TotalSeconds)
        }
        if ($exitCode -ne 0) {
            Write-Host "Verification failed at step '$($step.Name)' (exit code $exitCode); remaining steps were not run." -ForegroundColor Red
            exit $exitCode
        }
        if ($step.Report) {
            if (-not (Test-Path -LiteralPath $step.Report -PathType Leaf)) {
                Write-Host "Verification failed at step '$($step.Name)': missing JUnit report '$($step.Report)'." -ForegroundColor Red
                exit 1
            }
            $report = [xml](Get-Content -LiteralPath $step.Report -Raw)
            if (-not $report.SelectSingleNode('//testcase[not(skipped)]')) {
                Write-Host "Verification failed at step '$($step.Name)': no tests executed in '$($step.Report)'." -ForegroundColor Red
                exit 1
            }
        }
    }
    Write-Host "Verification passed: $($selected.Count) steps." -ForegroundColor Green
}
finally {
    Write-Host 'Verification timings:'
    foreach ($entry in $timings.GetEnumerator()) {
        Write-Host ('  {0,-40} {1,8:F2} s' -f $entry.Key, $entry.Value.TotalSeconds)
    }
    Write-Host ('  {0,-40} {1,8:F2} s' -f 'Total wall time', $started.Elapsed.TotalSeconds)
    try { Show-SlowestTests }
    catch { Write-Warning "Could not summarize JUnit reports: $_" }
}
