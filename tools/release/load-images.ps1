<#
.SYNOPSIS
  Loads a kit's images into Docker Desktop on a PC without internet access. The images are files of their own, one
  per image (<name>-<tag>.tar.gz with a .sha256): the kit's IMAGES.txt names them, and they are looked for in
  images\ next to the kit folder and in images\ inside it.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1
  powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1 -File E:\images\idcp-ray-gpu-ocrfix-1.3.1.tar.gz
  powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1 -Registry registry.example.internal/idcp   # and push them
#>
param(
  # only these image files (default: every file the kit's IMAGES.txt names)
  [string[]]$File = @(),
  # also push the images to this registry (log in first: docker login <registry>)
  [string]$Registry = ''
)
$ErrorActionPreference = 'Stop'
function Stop-Load([string]$text) { Write-Host "`nSTOPPED: $text" -ForegroundColor Red; exit 1 }
$kit = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$dirs = @((Join-Path $kit 'images'), (Join-Path (Split-Path $kit -Parent) 'images'))
if (-not $File.Count) {
  $list = Join-Path $kit 'IMAGES.txt'
  if (-not (Test-Path $list)) { Stop-Load "no IMAGES.txt in ${kit}: give the image files with -File" }
  foreach ($line in (Get-Content $list | Where-Object { $_.Trim() -and -not $_.Trim().StartsWith('#') })) {
    $name = ($line.Trim() -split '\s+')[0]
    $hit = $dirs | ForEach-Object { Join-Path $_ $name } | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $hit) { Stop-Load "the image file $name is missing: copy it (with its .sha256 file) into $($dirs[1])" }
    $File += $hit
  }
}
docker info *> $null
if ($LASTEXITCODE -ne 0) { Stop-Load 'Docker is not running: start Docker Desktop and wait for "Engine running"' }
foreach ($f in $File) {
  if (-not (Test-Path $f)) { Stop-Load "no file $f" }
  $f = (Resolve-Path $f).Path
  Write-Host "`n=== $(Split-Path $f -Leaf)" -ForegroundColor Cyan
  if (Test-Path "$f.sha256") {
    $want = ((Get-Content "$f.sha256" -TotalCount 1) -split '\s+')[0].ToLower()
    if ($want -ne (Get-FileHash -Algorithm SHA256 $f).Hash.ToLower()) { Stop-Load "$f is damaged: copy it again" }
    Write-Host '  ok: the checksum is right'
  }
  $out = docker load -i $f          # docker reads the .tar.gz as it is
  if ($LASTEXITCODE -ne 0) { Stop-Load "docker load failed for $f" }
  $out | ForEach-Object { Write-Host "  $_" }
  if ($Registry) {
    foreach ($image in ($out | ForEach-Object { if ($_ -match '^Loaded image: (.+)$') { $Matches[1] } })) {
      $remote = "$Registry/$(($image -split '/')[-1])"      # the last part of the name: bitnamilegacy/minio:<tag> becomes <registry>/minio:<tag>
      docker tag $image $remote
      docker push $remote
      if ($LASTEXITCODE -ne 0) { Stop-Load "could not push $remote" }
    }
  }
}
Write-Host "`n=== Done" -ForegroundColor Cyan
