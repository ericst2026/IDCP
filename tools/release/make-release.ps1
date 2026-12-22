<#
.SYNOPSIS
  Makes the IDCP release kit on Windows: idcp-onprem-<version>.tar, everything needed to install and run IDCP on
  machines without internet access. Run it on a PC WITH internet access, Docker Desktop and Git for Windows.

  It does two things:
    1. with -Fetch: downloads the installers, programs and packages into the download folder (tools\offline\pack.ps1);
    2. makes the kit from the images on this PC and the download folder (tools/release/make-release.sh, in Git Bash).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\release\make-release.ps1 -Fetch -Build     # everything, from nothing
  powershell -ExecutionPolicy Bypass -File tools\release\make-release.ps1                   # again, from what is there
  powershell -ExecutionPolicy Bypass -File tools\release\make-release.ps1 -Out E:\release

  The kit goes to ..\idcp-release next to the repository. The development kit: make-devkit.ps1.
#>
param(
  # download first (a file that is there already is not downloaded again)
  [switch]$Fetch,
  # build IDCP's images first (needs internet access); without it the images on this PC are used
  [switch]$Build,
  # save the images again even if the image file of this version is there already
  [switch]$Images,
  # the download folder (default: ..\idcp-offline next to the repository)
  [string]$Cache = '',
  # where the kit goes (default: ..\idcp-release next to the repository)
  [string]$Out = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'git-bash.ps1')
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $Cache) { $Cache = Join-Path (Split-Path $Root -Parent) 'idcp-offline' }
if (-not $Out) { $Out = Join-Path (Split-Path $Root -Parent) 'idcp-release' }

if ($Fetch) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'tools\offline\pack.ps1') -Out $Cache
  if ($LASTEXITCODE -ne 0) { throw "the download step failed (exit code $LASTEXITCODE)" }
}
$arguments = @('--cache', $Cache.Replace('\', '/'), '--out', $Out.Replace('\', '/'))
if ($Build) { $arguments += '--build' }
if ($Images) { $arguments += '--images' }
exit (Invoke-ReleaseScript 'make-release.sh' $arguments)
