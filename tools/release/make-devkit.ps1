<#
.SYNOPSIS
  Makes the IDCP development kit on Windows: idcp-devkit-<version>.tar, everything needed to develop IDCP on
  machines without internet access. Run it on a PC WITH internet access, Docker Desktop and Git for Windows.

  The images must be on this PC (make-release.ps1 -Build builds them) and the download folder filled
  (make-release.ps1 -Fetch, or tools\offline\pack.ps1). Commit your changes first: the kit's source is what git has.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\release\make-devkit.ps1
  powershell -ExecutionPolicy Bypass -File tools\release\make-devkit.ps1 -Out E:\release
#>
param(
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

$arguments = @('--cache', $Cache.Replace('\', '/'), '--out', $Out.Replace('\', '/'))
if ($Images) { $arguments += '--images' }
exit (Invoke-ReleaseScript 'make-devkit.sh' $arguments)
