# Run this once as Administrator on your always-on Windows PC
# 1. Opens Windows Firewall (Private profile) for the logger callback (TCP 8899) and local UI (TCP 8080)
# 2. Copies backend\config.example.json -> backend\config.json if not already present
# 3. Registers a Windows startup task under your current Windows user (S4U, Limited privileges)
# 4. Optionally prints Tailscale Funnel instructions for remote HTTPS access

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Backend = Join-Path $Root "backend"
$ConfigPath = Join-Path $Backend "config.json"
$ExampleConfigPath = Join-Path $Backend "config.example.json"

function Ensure-PrivateFirewallRule {
    param(
        [Parameter(Mandatory)][string]$DisplayName,
        [Parameter(Mandatory)][int]$Port
    )
    $existing = Get-NetFirewallRule -DisplayName $DisplayName -ErrorAction SilentlyContinue
    if ($existing) {
        Set-NetFirewallRule -DisplayName $DisplayName -Direction Inbound -Profile Private -Action Allow | Out-Null
    } else {
        New-NetFirewallRule `
            -DisplayName $DisplayName `
            -Direction Inbound `
            -Protocol TCP `
            -LocalPort $Port `
            -Profile Private `
            -Action Allow | Out-Null
    }
}

Write-Host "==> 1. Ensuring Private-profile Windows Firewall rules (TCP 8899 callback, TCP 8080 web/API)..." -ForegroundColor Cyan
Ensure-PrivateFirewallRule -DisplayName "SolarMonitor Logger Callback" -Port 8899
Ensure-PrivateFirewallRule -DisplayName "SolarMonitor Web API" -Port 8080

if (-not (Test-Path $ConfigPath)) {
    Write-Host "==> 2. Creating backend\config.json from backend\config.example.json..." -ForegroundColor Cyan
    if (-not (Test-Path $ExampleConfigPath)) {
        throw "Template not found: $ExampleConfigPath"
    }
    Copy-Item -Path $ExampleConfigPath -Destination $ConfigPath
    Write-Host "    Copied default config to $ConfigPath (edit battery_kwh, array_kwp, and location as needed)." -ForegroundColor Green
} else {
    Write-Host "==> 2. Keeping existing backend\config.json" -ForegroundColor Cyan
}

Write-Host "==> 3. Registering Windows startup task 'SolarMonitor'..." -ForegroundColor Cyan
$pyCmd = Get-Command python -ErrorAction SilentlyContinue
if ($pyCmd -and $pyCmd.Source -notlike "*WindowsApps*") {
    $python = $pyCmd.Source
} else {
    $found = Get-ChildItem `
        "C:\Program Files\Python*\python.exe", `
        "C:\Users\*\AppData\Local\Programs\Python\Python*\python.exe" `
        -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    $python = if ($found) { $found.FullName } else { $null }
}
if (-not $python) { throw "Python 3 not found. Install Python 3 first." }

$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
Write-Host "    Using Python: $python (Task user: $currentUser, S4U Limited)" -ForegroundColor Gray

$action = New-ScheduledTaskAction -Execute $python -Argument "`"$Backend\server.py`"" -WorkingDirectory $Backend
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Days 3650)

Register-ScheduledTask `
    -TaskName "SolarMonitor" `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Force | Out-Null
Start-ScheduledTask -TaskName "SolarMonitor"
Write-Host "    SolarMonitor task started and set to run 24/7 on boot." -ForegroundColor Green

Write-Host "==> 4. Tailscale Funnel check..." -ForegroundColor Cyan
if (Get-Command tailscale -ErrorAction SilentlyContinue) {
    Write-Host "    First set a dashboard password: python backend\set_password.py --username admin" -ForegroundColor Yellow
    Write-Host "    Then expose port 8080 over HTTPS: tailscale funnel --bg 8080" -ForegroundColor White
    Write-Host "    Check your HTTPS URL with: tailscale funnel status" -ForegroundColor White
} else {
    Write-Host "    Optional: Install Tailscale for Windows, set a password, then run: tailscale funnel --bg 8080" -ForegroundColor Yellow
}

Write-Host "`nDone! Local dashboard: http://localhost:8080" -ForegroundColor Green
