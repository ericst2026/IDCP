<#
.SYNOPSIS
  Loads the images of a kit into Docker Desktop on a PC without internet access.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1
  powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1 -File E:\idcp-images-1.0.0.tar.gz
  powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1 -Registry registry.example.internal/idcp   # and push them
#>
param(
  # the image file (default: the one in ..\images)
  [string]$File = '',
  # also push the images to this registry (log in first: docker login <registry>)
  [string]$Registry = ''
)
$ErrorActionPreference = 'Stop'
function Stop-Load([string]$text) { Write-Host "`nSTOPPED: $text" -ForegroundColor Red; exit 1 }
if (-not $File) {
  $found = Get-Item (Join-Path $PSScriptRoot '..\images\idcp-*images-*.tar.gz') -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
  if ($found) { $File = $found.FullName }
}
if (-not $File -or -not (Test-Path $File)) { Stop-Load 'no image file found: give it with -File (looked for ..\images\idcp-*images-*.tar.gz)' }
$File = (Resolve-Path $File).Path

$sumFile = "$File.sha256"
if (Test-Path $sumFile) {
  Write-Host "`n=== Check the file (a few minutes)" -ForegroundColor Cyan
  $want = ((Get-Content $sumFile -TotalCount 1) -split '\s+')[0].ToLower()
  $have = (Get-FileHash -Algorithm SHA256 $File).Hash.ToLower()
  if ($want -ne $have) { Stop-Load "$File is damaged: copy it again" }
  Write-Host '  ok: the checksum is right'
}

Write-Host "`n=== Load into Docker (5 to 15 minutes)" -ForegroundColor Cyan
docker info *> $null
if ($LASTEXITCODE -ne 0) { Stop-Load 'Docker is not running: start Docker Desktop and wait for "Engine running"' }
docker load -i $File          # docker reads the .tar.gz as it is
if ($LASTEXITCODE -ne 0) { Stop-Load 'docker load failed' }

$list = $File -replace '\.tar\.gz$', '.txt'
$images = @()
if (Test-Path $list) { $images = @(Get-Content $list | Where-Object { $_.Trim() }) }
if ($Registry) {
  Write-Host "`n=== Push to $Registry" -ForegroundColor Cyan
  foreach ($image in $images) {
    $remote = "$Registry/$(($image -split '/')[-1])"      # the last part of the name: bitnamilegacy/minio:<tag> becomes <registry>/minio:<tag>
    docker tag $image $remote
    docker push $remote
    if ($LASTEXITCODE -ne 0) { Stop-Load "could not push $remote" }
  }
}
Write-Host "`n=== Done" -ForegroundColor Cyan
$images | ForEach-Object { Write-Host "  $_" }
