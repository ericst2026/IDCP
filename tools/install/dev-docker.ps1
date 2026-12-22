<#
.SYNOPSIS
  The IDCP development environment in Docker Desktop, in one command (Windows; on Linux use dev-docker.sh).
  It ends with IDCP running from the code in <Install>\IDCP and the web app's dev server on http://localhost:5280:
  change a file in frontend\src and the page reloads.

  This is install-windows-docker.ps1 in development mode. Docker Desktop must be installed and running first
  (install\windows.md, steps A2 and A3). Works without internet.
  It needs the development kit (idcp-devkit-<version>): the source with its history and the development images.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File dev-docker.ps1
  powershell -ExecutionPolicy Bypass -File dev-docker.ps1 -Kit E:\idcp-devkit-1.0.0 -Install D:\idcp
#>
param(
  # the unpacked development kit (default: the kit this script is in, else C:\idcp-kit)
  [string]$Kit = '',
  # where IDCP goes: the project is copied to <Install>\IDCP
  [string]$Install = 'C:\idcp'
)
& (Join-Path $PSScriptRoot 'install-windows-docker.ps1') -Kit $Kit -Install $Install -Dev
exit $LASTEXITCODE
