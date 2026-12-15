# Helpers shared by the install scripts in this folder (they load this file; it is not run by itself).
# Written for Windows PowerShell 5.1, which every Windows 10 and 11 has.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Say([string]$text) { Write-Host "`n=== $text" -ForegroundColor Cyan }
function Ok([string]$text) { Write-Host "  ok: $text" -ForegroundColor Green }
function Note([string]$text) { Write-Host "  note: $text" -ForegroundColor Yellow }
# stop the script with a clear message (and what to do)
function Stop-Install([string]$text) { Write-Host "`nSTOPPED: $text" -ForegroundColor Red; exit 1 }
# run a program; a non-zero exit code stops the script
function Run([string]$what, [scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { Stop-Install "$what failed (exit code $LASTEXITCODE)" }
}
# run a program without showing what it prints: true when it ends without an error
function Test-Quiet([scriptblock]$cmd) {
  $ErrorActionPreference = 'Continue'
  try { & $cmd *> $null } catch { return $false }
  return ($LASTEXITCODE -eq 0)
}
function Test-Port([int]$port) {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $c.Close() }
}
function Wait-Until([string]$what, [int]$seconds, [scriptblock]$test) {
  for ($i = 0; $i -lt $seconds; $i += 2) { if (& $test) { return }; Start-Sleep 2 }
  Stop-Install "$what did not come up within $seconds seconds"
}
function Test-Url([string]$url) {
  try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 $url; return ($r.StatusCode -eq 200) } catch { return $false }
}

# the bundle folder: the one this script is in (<bundle>\IDCP\tools\install), else C:\idcp-offline
function Find-Bundle([string]$given) {
  if ($given) { $b = $given }
  else {
    $up = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
    if ((Test-Path (Join-Path $up 'images')) -or (Test-Path (Join-Path $up 'windows'))) { $b = $up } else { $b = 'C:\idcp-offline' }
  }
  if (-not (Test-Path $b)) { Stop-Install "the bundle folder $b does not exist. Copy idcp-offline to this PC first, or give its place with -Bundle" }
  return (Resolve-Path $b).Path
}
function Need-InBundle([string]$bundle, [string[]]$paths) {
  foreach ($p in $paths) {
    if (-not (Test-Path (Join-Path $bundle $p))) { Stop-Install "the bundle has no $p (looked in $bundle). Make the bundle again: install\offline-bundle.md" }
  }
}

function New-Secret() {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return [Convert]::ToBase64String($b)
}
# Set-EnvKey <file> <KEY> <value>: writes KEY=value only if the file has no value for KEY yet (an existing value stays).
# Returns true when it wrote the value.
function Set-EnvKey([string]$file, [string]$key, [string]$value) {
  $lines = @()
  if (Test-Path $file) { $lines = @(Get-Content $file) }
  if ($lines | Where-Object { $_ -match "^$key=.+" }) { return $false }
  $found = $false
  $lines = @($lines | ForEach-Object { if ($_ -match "^$key=") { $found = $true; "$key=$value" } else { $_ } })
  if (-not $found) { $lines += "$key=$value" }
  # ascii without a byte order mark: Docker and Node.js read the file as it is
  [IO.File]::WriteAllLines($file, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
  return $true
}
# the three keys every installation needs: made once, never shown, never replaced
function Set-Keys([string]$file) {
  foreach ($k in 'IDFP_SECRET_KEY', 'IDFP_JWT_SECRET', 'IDFP_WORKER_TOKEN') {
    if (Set-EnvKey $file $k (New-Secret)) { Ok "$k made" } else { Ok "$k is set already (kept)" }
  }
}
# copy the project from the bundle unless it is there already
function Copy-Project([string]$bundle, [string]$app) {
  if (Test-Path (Join-Path $app 'docker-compose.yml')) { Ok "the project is in $app already (left as it is)"; return }
  New-Item -ItemType Directory -Force $app | Out-Null
  robocopy (Join-Path $bundle 'IDCP') $app /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
  if ($LASTEXITCODE -ge 8) { Stop-Install "copying the project to $app failed (robocopy exit code $LASTEXITCODE)" }
  $global:LASTEXITCODE = 0
  Ok "the project is in $app"
}
