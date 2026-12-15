<#
.SYNOPSIS
  IDCP on Windows with Docker Desktop, in one command: the steps of install\windows.md, part A, from step A4 on.
  Works without internet: everything comes from the offline bundle.

  Docker Desktop itself (with WSL) must be installed and running first: a script cannot do that, because it needs
  a restart of the computer and your answers in the installer. If it is missing, this script says exactly what to do.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install-windows-docker.ps1
  powershell -ExecutionPolicy Bypass -File install-windows-docker.ps1 -Bundle E:\idcp-offline -Install D:\idcp
  powershell -ExecutionPolicy Bypass -File install-windows-docker.ps1 -Dev      # development: see dev-docker.ps1

  The script can be run again: a step that is already done is skipped, and keys that exist are kept.
#>
param(
  # the offline bundle (default: the bundle this script is in, else C:\idcp-offline)
  [string]$Bundle = '',
  # where IDCP goes: the project is copied to <Install>\IDCP
  [string]$Install = 'C:\idcp',
  # development: the code is read from <Install>\IDCP, and the web app's dev server runs on port 5280.
  # Without it: production, everything inside the containers, the web app on port 80.
  [switch]$Dev
)
. (Join-Path $PSScriptRoot 'lib.ps1')
$Bundle = Find-Bundle $Bundle
$App = Join-Path $Install 'IDCP'
$mode = 'production'; if ($Dev) { $mode = 'development' }

Say '1/7 Check Docker Desktop and the bundle'
Need-InBundle $Bundle @('images\idcp-core.tar', 'IDCP\docker-compose.yml')
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host @"

Docker Desktop is not installed. Do these steps by hand (install\windows.md, steps A2 and A3), then run this script again:

  1. Open PowerShell as administrator and run:
       dism.exe /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
       dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
  2. Restart the computer.
  3. Double-click  $Bundle\windows\wsl.<version>.x64.msi  and finish the installer.
  4. Double-click  $Bundle\windows\Docker Desktop Installer.exe  (keep "Use WSL 2" ticked).
  5. Start Docker Desktop and wait until it says "Engine running".
"@
  Stop-Install 'Docker Desktop is not installed'
}
if (-not (Test-Quiet { docker info })) { Stop-Install 'Docker is installed but not running: start Docker Desktop, wait for "Engine running" (bottom left), then run this script again' }
if (-not (Test-Quiet { docker compose version })) { Stop-Install '"docker compose" is missing: install the Docker Desktop of the bundle (windows\Docker Desktop Installer.exe)' }
Ok "Docker is running; bundle: $Bundle; install folder: $Install; mode: $mode"

Say "2/7 Copy the project to $App"
Copy-Project $Bundle $App
New-Item -ItemType Directory -Force (Join-Path $App 'data\hot') | Out-Null
Set-Location $App

Say '3/7 Load the images (5 to 15 minutes the first time)'
$images = 'idcp-api:dev', 'idcp-ray:dev', 'idcp-search:dev', 'idcp-web:dev', 'idcp-web-dev:dev', 'mongo:7', 'bitnamilegacy/minio:2025.4.22'
$missing = @()
foreach ($image in $images) { if (-not (Test-Quiet { docker image inspect $image })) { $missing += $image } }
if ($missing.Count) { Run 'loading the images' { docker load -i (Join-Path $Bundle 'images\idcp-core.tar') } } else { Ok 'all images are loaded already' }

Say '4/7 Make sure the ports are free'
$running = @(docker ps --filter 'name=idcp-' --format '{{.Names}}')
if ($running.Count) { Ok "IDCP containers are running already ($($running.Count)): their ports are in use by IDCP itself" }
else {
  $ports = 8080, 8266, 27027, 9300, 9301, 9310, 9311, 9201
  if ($Dev) { $ports += 5280 } else { $ports += 80 }
  $taken = @($ports | Where-Object { Test-Port $_ })
  if ($taken.Count) { Stop-Install "another program uses port $($taken -join ', '). Close it, or change IDCP's port: install\docker.md, 'Change a port'" }
  Ok 'the ports are free'
}

Say '5/7 Set the keys (.env)'
$envFile = Join-Path $App '.env'
Set-Keys $envFile

Say '6/7 Start IDCP'
if ($Dev) {
  Run 'starting IDCP' { docker compose up -d --no-build --scale ray-worker=2 }
  Run 'starting the dev server of the web app' { docker compose --profile ui up -d --no-build web-dev }
} else {
  Run 'starting IDCP' { docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=2 }
}
Write-Host '  waiting for the seed (operators, flows, demo data, accounts): 1 to 3 minutes...'
$code = docker wait idcp-seed
if ("$code".Trim() -ne '0') { Stop-Install 'the seed failed:  docker compose logs seed' }
Ok 'seed complete'

Say '7/7 Check'
Run 'copying the check script' { docker cp (Join-Path $PSScriptRoot 'check.mjs') idcp-api:/tmp/idcp-check.mjs }
Run 'the check list' { docker exec idcp-api node /tmp/idcp-check.mjs http://localhost:8000 }
$workers = @(docker ps --filter 'name=idcp-ray-worker' --filter 'status=running' -q).Count
if ($workers -lt 1) { Stop-Install 'no Ray worker is running:  docker compose logs ray-worker' }
Ok "$workers Ray workers are running"
if ($Dev) { $web = 'http://localhost:5280' }
else {
  $port = '80'
  $line = Get-Content $envFile | Where-Object { $_ -match '^IDFP_WEB_PORT=(\d+)' } | Select-Object -First 1
  if ($line) { $port = ($line -split '=')[1].Trim() }
  $web = 'http://localhost'; if ($port -ne '80') { $web = "http://localhost:$port" }
}
Wait-Until "the web app at $web" 120 { Test-Url $web }
Ok "the web app answers at $web"

if ($Dev) {
  Write-Host @"

IDCP runs in development mode.

  Open            $web      (the API itself: http://localhost:8080)
  Sign in         admin / admin1234
  The code        $App   (server\, runtime\, frontend\src\)

After a change:
  frontend\src\   nothing to do: the page reloads by itself
  server\         cd $App; docker compose restart api
  runtime\        cd $App; docker compose restart ray-head ray-worker api
More: install\windows.md, step A11, and install\docker.md.
"@ -ForegroundColor Green
} else {
  Write-Host @"

IDCP is installed and running.

  Open            $web
  Sign in         admin / admin1234

Next:
  1. Change the admin password: the round initial at the top right, then Account, then Password.
  2. Keep a copy of the master key somewhere safe, apart from backups: the line IDFP_SECRET_KEY in $envFile
  3. For other computers to reach it, allow the port in Windows Firewall: install\windows.md, step A8.
  4. Everyday commands and problems: install\windows.md, step A12, and install\docker.md.
"@ -ForegroundColor Green
}
