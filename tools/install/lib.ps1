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

# The kit: the unpacked release kit (idcp-onprem-<version>) or development kit (idcp-devkit-<version>).
# Its folder is the one this script is in (<kit>\scripts, or <kit>\app\tools\install), else C:\idcp-kit.
function Find-Kit([string]$given) {
  $k = $given
  if (-not $k) {
    foreach ($up in '..', '..\..\..') {
      $d = Join-Path $PSScriptRoot $up
      if ((Test-Path (Join-Path $d 'VERSION')) -and (Test-Path (Join-Path $d 'IMAGES.txt'))) { $k = $d; break }
    }
  }
  if (-not $k) { $k = 'C:\idcp-kit' }
  if (-not (Test-Path $k)) { Stop-Install "the kit folder $k does not exist. Unpack the kit on this PC first (docs\install\windows.md), or give its place with -Kit" }
  return (Resolve-Path $k).Path
}
function Need-InKit([string]$kit, [string[]]$paths) {
  foreach ($p in $paths) {
    if (-not (Test-Path (Join-Path $kit $p))) { Stop-Install "the kit has no $p (looked in $kit). The kit's README.md lists what it holds and what was left out" }
  }
}
# Find-InKit <kit> <pattern>...: the full path of the first file or folder that fits one of the patterns (the last
# by name), or nothing
function Find-InKit([string]$kit, [string[]]$patterns) {
  foreach ($p in $patterns) {
    $hit = Get-Item (Join-Path $kit $p) -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
    if ($hit) { return $hit.FullName }
  }
  return $null
}
# The kit's images are files of their own, one per image (<name>-<tag>.tar.gz, each with a .sha256), NOT in the kit:
# the kit's IMAGES.txt names them, one line per file: "<file> <image> [<image>...]". They are looked for in the
# folder images\ in the kit and in the folder images\ next to the kit (where the image files were copied).
function Get-KitImageFiles([string]$kit) {
  $list = Join-Path $kit 'IMAGES.txt'
  if (-not (Test-Path $list)) { Stop-Install "the kit has no IMAGES.txt (looked in $kit)" }
  return @(Get-Content $list | Where-Object { $_.Trim() -and -not $_.Trim().StartsWith('#') } | ForEach-Object {
    $parts = @($_.Trim() -split '\s+')
    [pscustomobject]@{ File = $parts[0]; Images = @($parts | Select-Object -Skip 1) }
  })
}
function Get-KitImageList([string]$kit) { return @(Get-KitImageFiles $kit | ForEach-Object { $_.Images }) }
function Find-ImageFile([string]$kit, [string]$name) {
  foreach ($d in @((Join-Path $kit 'images'), (Join-Path (Split-Path $kit -Parent) 'images'))) {
    $f = Join-Path $d $name
    if (Test-Path $f) { return $f }
  }
  return $null
}
# the tag of the IDCP images: the kit's version in a release kit, "dev" in a development kit
function Get-KitTag([string]$kit) {
  if ((Get-KitImageList $kit) -contains 'idcp-api:dev') { return 'dev' }
  return (Get-Content (Join-Path $kit 'VERSION') -TotalCount 1).Trim()
}
# load each image file whose images are not in Docker yet, after checking its checksum (docker load reads .tar.gz as it is)
function Import-KitImages([string]$kit) {
  foreach ($e in (Get-KitImageFiles $kit)) {
    $missing = @($e.Images | Where-Object { -not (Test-Quiet { docker image inspect $_ }) })
    if (-not $missing.Count) { Ok "$($e.File): loaded already"; continue }
    $f = Find-ImageFile $kit $e.File
    if (-not $f) { Stop-Install "the image file $($e.File) is missing: copy it (with its .sha256 file) into $(Join-Path (Split-Path $kit -Parent) 'images') (the kit's README.md: The images)" }
    if (Test-Path "$f.sha256") {
      $want = ((Get-Content "$f.sha256" -TotalCount 1) -split '\s+')[0]
      if ((Get-FileHash $f -Algorithm SHA256).Hash -ne $want.ToUpper()) { Stop-Install "$f is damaged: copy it again" }
    }
    Run "loading $($e.File)" { docker load -i $f }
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
# Set-EnvValue <file> <KEY> <value>: writes KEY=value, also over an older value (for settings that are not secrets);
# an empty value takes the line out
function Set-EnvValue([string]$file, [string]$key, [string]$value) {
  $lines = @()
  if (Test-Path $file) { $lines = @(Get-Content $file | Where-Object { $_ -notmatch "^$key=" }) }
  if ($value) { $lines += "$key=$value" }
  [IO.File]::WriteAllLines($file, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
}
# the three keys every installation needs: made once, never shown, never replaced
function Set-Keys([string]$file) {
  foreach ($k in 'IDFP_SECRET_KEY', 'IDFP_JWT_SECRET', 'IDFP_WORKER_TOKEN') {
    if (Set-EnvKey $file $k (New-Secret)) { Ok "$k made" } else { Ok "$k is set already (kept)" }
  }
}
# copy the project unless it is there already: from the release kit's app folder, or (development kit) out of the
# git bundle, with its history
function Copy-Project([string]$kit, [string]$app) {
  if (Test-Path (Join-Path $app 'docker-compose.yml')) { Ok "the project is in $app already (left as it is)"; return }
  $source = Join-Path $kit 'app'
  $bundle = Join-Path $kit 'source\idcp.git.bundle'
  if (Test-Path $source) {
    New-Item -ItemType Directory -Force $app | Out-Null
    robocopy $source $app /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    if ($LASTEXITCODE -ge 8) { Stop-Install "copying the project to $app failed (robocopy exit code $LASTEXITCODE)" }
    $global:LASTEXITCODE = 0
  } elseif (Test-Path $bundle) {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
      Stop-Install "Git is not installed. Install it from the kit (double-click $(Join-Path $kit 'tools\windows\Git-<version>-64-bit.exe'), keep every default), open a NEW PowerShell window and run this script again"
    }
    New-Item -ItemType Directory -Force (Split-Path $app -Parent) | Out-Null
    Run 'taking the source out of the kit (git clone)' { git clone --quiet $bundle $app }
  } else { Stop-Install "the kit has no app folder and no source\idcp.git.bundle (looked in $kit)" }
  Ok "the project is in $app"
}
