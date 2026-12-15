<#
.SYNOPSIS
  Starts IDCP directly on Windows (no Docker): MongoDB, the search node, the API and the web app, each in its own
  window. Close a window (or press Ctrl+C in it) to stop that part. Set up first: install/windows.md, part B
  (or tools\install\install-windows-native.ps1, which does all of it).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\native\start-windows.ps1
  powershell -ExecutionPolicy Bypass -File tools\native\start-windows.ps1 -Base D:\idcp -NoSearch
  powershell -ExecutionPolicy Bypass -File tools\native\start-windows.ps1 -Watch     # the API restarts when its code changes
#>
param(
  # the folder that holds programs\ and data\ (install/windows.md, part B, step 2)
  [string]$Base = 'C:\idcp',
  # do not start Elasticsearch (search then runs on MongoDB; content search is off)
  [switch]$NoSearch,
  # the port of the web app's dev server
  [int]$WebPort = 5280,
  # development: start the API with "node --watch", so that it restarts after every change in server\src
  [switch]$Watch
)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$mongod = Join-Path $Base 'programs\mongodb\bin\mongod.exe'
$elastic = Join-Path $Base 'programs\elasticsearch\bin\elasticsearch.bat'
$envFile = Join-Path $Root 'server\.env'
foreach ($f in @($mongod, $envFile, (Join-Path $Root 'runtime\.venv\Scripts\python.exe'))) {
  if (-not (Test-Path $f)) { throw "missing: $f  (see install/windows.md, part B)" }
}
foreach ($d in 'mongo', 'cold', 'warm', 'hot') { New-Item -ItemType Directory -Force (Join-Path $Base "data\$d") | Out-Null }

# the ports are the ones written in server\.env (step B6): PORT, IDFP_MONGO_URI, IDFP_SEARCH_URL
function Read-Setting([string]$key) {
  $line = Get-Content $envFile | Where-Object { $_ -match "^$key=" } | Select-Object -First 1
  if ($line) { return ($line -replace "^$key=", '').Trim() }
  return ''
}
$apiPort = 8000; if ((Read-Setting 'PORT') -match '^\d+$') { $apiPort = [int](Read-Setting 'PORT') }
$mongoPort = 27027; if ((Read-Setting 'IDFP_MONGO_URI') -match ':(\d+)') { $mongoPort = [int]$Matches[1] }
$searchPort = 9201; if ((Read-Setting 'IDFP_SEARCH_URL') -match ':(\d+)') { $searchPort = [int]$Matches[1] }

function Open-Window([string]$title, [string]$folder, [string]$command) {
  Start-Process powershell -WorkingDirectory $folder -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle = '$title'; $command"
}
function Port-Open([int]$port) {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $c.Close() }
}
function Wait-Port([string]$name, [int]$port, [int]$seconds = 120) {
  Write-Host "waiting for $name (port $port)..."
  for ($i = 0; $i -lt $seconds; $i++) { if (Port-Open $port) { return }; Start-Sleep 1 }
  throw "$name did not start: look at its window"
}

if (Port-Open $mongoPort) { Write-Host 'MongoDB is already running' }
else { Open-Window 'IDCP MongoDB' $Base "& '$mongod' --dbpath '$(Join-Path $Base 'data\mongo')' --port $mongoPort --bind_ip 127.0.0.1" }
if (-not $NoSearch) {
  if (-not (Test-Path $elastic)) { Write-Host "no search node at ${elastic}: starting without it" -ForegroundColor Yellow }
  elseif (Port-Open $searchPort) { Write-Host 'the search node is already running' }
  else { Open-Window 'IDCP search' $Base "& '$elastic'" }
}
Wait-Port 'MongoDB' $mongoPort
if (Port-Open $apiPort) { Write-Host 'the API is already running' }
else {
  $node = 'node src/index.js'; if ($Watch) { $node = 'node --watch src/index.js' }
  Open-Window 'IDCP API' (Join-Path $Root 'server') $node
}
Wait-Port 'the API' $apiPort
if (Port-Open $WebPort) { Write-Host 'the web app is already running' }
else { Open-Window 'IDCP web app' (Join-Path $Root 'frontend') "`$env:IDFP_API = 'http://localhost:$apiPort'; npm run dev -- --port $WebPort" }
Wait-Port 'the web app' $WebPort
Write-Host "`nIDCP is running: http://localhost:$WebPort" -ForegroundColor Green
