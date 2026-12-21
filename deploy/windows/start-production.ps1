# 6DS Control Center: production start on a Windows server WITHOUT Docker.
# The app listens on 127.0.0.1:8000 only; Caddy (caddy.exe, same server) is the only thing on the network (HTTPS).
# Run as a service with NSSM:   nssm install 6DS-ControlCenter powershell.exe -ExecutionPolicy Bypass -File <this file>
param(
  [string]$DataDir   = 'D:\6DS\data',       # database, uploads, logs: on a persistent, backed-up disk
  [string]$BackupDir = 'D:\6DS\backups',
  [string]$HostName  = '6ds.sunmobility.internal',
  [int]$Port         = 8000                  # Caddy's Caddyfile must proxy to the same port
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
# Find a Python that really runs: skip the Microsoft Store "python.exe" placeholder in WindowsApps.
$candidates = @($env:SIXDS_PYTHON) + @(Get-Command python, py -All -ErrorAction SilentlyContinue | ForEach-Object Source) +
  @("$env:ProgramFiles\Python312\python.exe", "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe")
$py = $candidates | Where-Object { $_ -and $_ -notmatch '\\WindowsApps\\' -and (Test-Path $_) } |
  Where-Object { try { & $_ -c "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)" 2>$null; $LASTEXITCODE -eq 0 } catch { $false } } |
  Select-Object -First 1
if (-not $py) { throw 'Python 3.11+ not found. Install Python 3.12 for all users, or set SIXDS_PYTHON to python.exe' }
Write-Host "Using $py"

$env:SIXDS_ENV = 'production'
$env:SIXDS_DATA_DIR = $DataDir
$env:SIXDS_BACKUP_DIR = $BackupDir
$env:SIXDS_ALLOWED_HOSTS = $HostName
if (-not $env:SIXDS_BACKUP_HOURS) { $env:SIXDS_BACKUP_HOURS = '24' }

if (-not (Test-Path "$root\frontend\dist\index.html")) { throw "frontend\dist is missing: run 'npm ci; npm run build' in frontend first" }
Set-Location "$root\backend"
Get-Content requirements.txt | Where-Object { $_ -and $_ -notmatch '^\s*#' -and $_ -notmatch '^(pytest|httpx)' } | Set-Content -Encoding ascii "$env:TEMP\sixds-req.txt"
& $py -m pip install -q -r "$env:TEMP\sixds-req.txt"
& $py -m uvicorn app.main:app --host 127.0.0.1 --port $Port --proxy-headers --forwarded-allow-ips 127.0.0.1 --workers 1
