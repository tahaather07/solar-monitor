<#
.SYNOPSIS
    Atomic release deployment script for the Solar Monitor Windows backend.
.DESCRIPTION
    Fetches the target commit from origin, compiles all backend Python files,
    restarts the SolarMonitor Scheduled Task, verifies GET /api/health returns
    ok=true on the deployed commit SHA, and automatically rolls back to the
    previous commit on any syntax or health-check failure.
    Never touches gitignored runtime files (backend\config.json, backend\data\).
#>
[CmdletBinding()]
param(
    [string]$TargetRef = "origin/main",
    [string]$BranchName = "main",
    [string]$RepoDir = "C:\solar-monitor",
    [string]$TaskName = "SolarMonitor",
    [string]$HealthUrl = "http://127.0.0.1:8080/api/health",
    [int]$HealthTimeoutSeconds = 45,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

function Resolve-PythonExe {
    param([string]$ScheduledTaskName)
    try {
        $task = Get-ScheduledTask -TaskName $ScheduledTaskName -ErrorAction SilentlyContinue
        if ($task -and $task.Actions.Count -gt 0) {
            $exe = $task.Actions[0].Execute
            if ($exe -and (Test-Path $exe)) {
                return $exe
            }
        }
    } catch {}

    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pyCmd -and $pyCmd.Source -notlike "*WindowsApps*") {
        return $pyCmd.Source
    }

    $found = Get-ChildItem `
        "C:\Program Files\Python*\python.exe", `
        "C:\Users\*\AppData\Local\Programs\Python\Python*\python.exe" `
        -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    if ($found) {
        return $found.FullName
    }
    throw "Python 3 executable not found."
}

function Invoke-Git {
    param([Parameter(Mandatory)][string[]]$Args)
    $safeDir = ($RepoDir -replace '\\', '/')
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & git -c "safe.directory=$safeDir" -C $RepoDir @Args 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) {
        throw "git $($Args -join ' ') failed (exit $code): $($output -join "`n")"
    }
    return ($output | ForEach-Object { $_.ToString() })
}

function Write-ReleaseMetadata {
    param(
        [string]$FullSha,
        [string]$Branch,
        [string]$CommittedAt
    )
    $releasePath = Join-Path $RepoDir "backend\.release.json"
    $payload = [ordered]@{
        sha          = $FullSha.Substring(0, [Math]::Min(7, $FullSha.Length))
        full_sha     = $FullSha
        branch       = $Branch
        committed_at = $CommittedAt
        deployed_at  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    } | ConvertTo-Json -Compress
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($releasePath, $payload, $utf8NoBom)
}

function Test-BackendCompile {
    param([string]$PythonExe)
    $pyFiles = Get-ChildItem (Join-Path $RepoDir "backend") -Filter "*.py" -File |
        Where-Object { $_.Name -notlike "._*" } |
        Select-Object -ExpandProperty FullName
    if (-not $pyFiles -or $pyFiles.Count -eq 0) {
        throw "No Python files found in $RepoDir\backend"
    }
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $out = & $PythonExe -m py_compile @pyFiles 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) {
        throw "Python syntax check failed:`n$($out -join "`n")"
    }
}

function Restart-SolarTask {
    param([string]$ScheduledTaskName)
    Write-Host "==> Stopping Scheduled Task '$ScheduledTaskName'..."
    Stop-ScheduledTask -TaskName $ScheduledTaskName -ErrorAction SilentlyContinue

    # Wait up to 10s for existing server.py process to release sockets & SQLite WAL cleanly
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline) {
        $procs = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like "*solar-monitor*server.py*" }
        if (-not $procs) { break }
        Start-Sleep -Milliseconds 500
    }

    $stragglers = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*solar-monitor*server.py*" }
    foreach ($p in $stragglers) {
        Write-Host "    Terminating lingering server.py PID $($p.ProcessId)..."
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }

    Start-Sleep -Milliseconds 500
    Write-Host "==> Starting Scheduled Task '$ScheduledTaskName'..."
    Start-ScheduledTask -TaskName $ScheduledTaskName
}

function Wait-ForHealth {
    param(
        [string]$Url,
        [string]$ExpectedFullSha,
        [int]$TimeoutSeconds
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastErr = "No response"
    while ((Get-Date) -lt $deadline) {
        try {
            $res = Invoke-RestMethod -Uri $Url -TimeoutSec 3 -Method Get
            if ($res -and $res.ok -eq $true) {
                $runningSha = $null
                if ($res.version -and $res.version.full_sha) {
                    $runningSha = [string]$res.version.full_sha
                }
                if (-not $ExpectedFullSha -or -not $runningSha -or $runningSha -eq $ExpectedFullSha) {
                    return $res
                }
                $lastErr = "Health responded with old SHA '$runningSha' (waiting for '$ExpectedFullSha')"
            } else {
                $lastErr = "Health returned ok != true"
            }
        } catch {
            $lastErr = $_.Exception.Message
        }
        Start-Sleep -Seconds 2
    }
    throw "Health check timed out after ${TimeoutSeconds}s ($Url): $lastErr"
}

if (-not (Test-Path (Join-Path $RepoDir ".git"))) {
    throw "$RepoDir is not a git repository."
}

$pythonExe = Resolve-PythonExe -ScheduledTaskName $TaskName
Write-Host "==> Repo: $RepoDir | Python: $pythonExe"

$prevSha = (Invoke-Git -Args @("rev-parse", "HEAD") | Select-Object -Last 1).Trim()
$prevCommittedAt = (Invoke-Git -Args @("log", "-1", "--format=%cI", $prevSha) | Select-Object -Last 1).Trim()

Write-Host "==> Fetching origin..."
Invoke-Git -Args @("fetch", "--prune", "origin") | Out-Null

$targetSha = (Invoke-Git -Args @("rev-parse", "--verify", "$TargetRef^{commit}") | Select-Object -Last 1).Trim()
$targetCommittedAt = (Invoke-Git -Args @("log", "-1", "--format=%cI", $targetSha) | Select-Object -Last 1).Trim()

Write-Host "==> Previous SHA: $($prevSha.Substring(0,7)) | Target SHA: $($targetSha.Substring(0,7))"

if ($targetSha -eq $prevSha -and -not $Force) {
    Write-Host "==> Already on target commit $($targetSha.Substring(0,7)). Verifying live health..."
    try {
        $health = Wait-ForHealth -Url $HealthUrl -ExpectedFullSha "" -TimeoutSeconds 10
        Write-Host "==> Healthy (state=$($health.state), uptime=$($health.uptime_s)s). Nothing to deploy."
        Write-Output ("DEPLOY_RESULT=" + (@{
            status    = "up_to_date"
            sha       = $targetSha.Substring(0, 7)
            full_sha  = $targetSha
            state     = $health.state
            connected = $health.connected
            uptime_s  = $health.uptime_s
        } | ConvertTo-Json -Compress))
        exit 0
    } catch {
        Write-Host "==> Service was unhealthy on current commit; proceeding with restart..."
    }
}

Write-Host "==> Checking out $BranchName -> $($targetSha.Substring(0,7)) (preserving config.json & data/)..."
Invoke-Git -Args @("checkout", "-B", $BranchName, $targetSha) | Out-Null

try {
    Write-Host "==> Compiling backend Python files..."
    Test-BackendCompile -PythonExe $pythonExe
} catch {
    Write-Error "Pre-restart compile failed: $_"
    Write-Host "==> Rolling back working tree to $($prevSha.Substring(0,7)) (live service untouched)..."
    Invoke-Git -Args @("checkout", "-B", $BranchName, $prevSha) | Out-Null
    exit 1
}

Write-ReleaseMetadata -FullSha $targetSha -Branch $BranchName -CommittedAt $targetCommittedAt

try {
    Restart-SolarTask -ScheduledTaskName $TaskName
    Write-Host "==> Waiting for $HealthUrl (up to ${HealthTimeoutSeconds}s)..."
    $health = Wait-ForHealth -Url $HealthUrl -ExpectedFullSha $targetSha -TimeoutSeconds $HealthTimeoutSeconds
    Write-Host "==> Deploy verified! Running $($targetSha.Substring(0,7)) (state=$($health.state), connected=$($health.connected), uptime=$($health.uptime_s)s)"
    Write-Output ("DEPLOY_RESULT=" + (@{
        status    = "deployed"
        sha       = $targetSha.Substring(0, 7)
        full_sha  = $targetSha
        prev_sha  = $prevSha.Substring(0, 7)
        state     = $health.state
        connected = $health.connected
        uptime_s  = $health.uptime_s
    } | ConvertTo-Json -Compress))
    exit 0
} catch {
    $deployErr = $_.Exception.Message
    Write-Error "Deploy verification failed: $deployErr"
    Write-Host "==> Rolling back to previous commit $($prevSha.Substring(0,7))..."
    Invoke-Git -Args @("checkout", "-B", $BranchName, $prevSha) | Out-Null
    Write-ReleaseMetadata -FullSha $prevSha -Branch $BranchName -CommittedAt $prevCommittedAt
    Restart-SolarTask -ScheduledTaskName $TaskName
    try {
        $rbHealth = Wait-ForHealth -Url $HealthUrl -ExpectedFullSha "" -TimeoutSeconds 30
        Write-Host "==> Rollback succeeded: running $($prevSha.Substring(0,7)) (state=$($rbHealth.state))"
    } catch {
        Write-Error "CRITICAL: Rollback health check also failed: $_"
    }
    exit 1
}
