<#
.SYNOPSIS
  The IDCP development environment directly on Windows (no Docker), in one command.
  It ends with MongoDB, the search node, the API and the web app's dev server running, each in its own window, and
  the web app at http://localhost:5280. The API restarts by itself after a change in server\src, and the page
  reloads after a change in frontend\src.

  This is install-windows-native.ps1 with -Watch: see that script for what it installs. Works without internet.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File dev-windows.ps1
  powershell -ExecutionPolicy Bypass -File dev-windows.ps1 -Kit E:\idcp-devkit-1.0.0 -Install D:\idcp
  powershell -ExecutionPolicy Bypass -File dev-windows.ps1 -NoSearch -WebPort 5281
#>
param(
  # the unpacked development kit (default: the kit this script is in, else C:\idcp-kit)
  [string]$Kit = '',
  # where IDCP goes: the project in <Install>\IDCP, the programs in <Install>\programs, the data in <Install>\data
  [string]$Install = 'C:\idcp',
  # do not set up or start the search node
  [switch]$NoSearch,
  # the search node's Java memory (lower it to 512m on a PC with 8 GB)
  [string]$SearchHeap = '1g',
  # the ports, for a PC where the usual ones are taken
  [int]$ApiPort = 8000,
  [int]$MongoPort = 27027,
  [int]$SearchPort = 9201,
  [int]$WebPort = 5280
)
& (Join-Path $PSScriptRoot 'install-windows-native.ps1') @PSBoundParameters -Watch
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host @"
For developing:
  the server tests     cd $Install\IDCP\server; npm test
  the runtime tests    cd $Install\IDCP\runtime; .venv\Scripts\python.exe -m pytest -q
  a change in runtime\ is used after a restart of the API (Ctrl+C in its window, then: node --watch src/index.js)
"@
