<#
.SYNOPSIS
  The IDCP development environment in Docker Desktop, in one command (Windows; on Linux use dev-docker.sh).
  It ends with IDCP running from the code in <Install>\IDCP and the web app's dev server on http://localhost:5280:
  change a file in frontend\src and the page reloads.

  This is install-windows-docker.ps1 in development mode. Docker Desktop must be installed and running first
  (install\windows.md, steps A2 and A3). Works without internet.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File dev-docker.ps1
  powershell -ExecutionPolicy Bypass -File dev-docker.ps1 -Bundle E:\idcp-offline -Install D:\idcp
#>
param(
  # the offline bundle (default: the bundle this script is in, else C:\idcp-offline)
  [string]$Bundle = '',
  # where IDCP goes: the project is copied to <Install>\IDCP
  [string]$Install = 'C:\idcp'
)
& (Join-Path $PSScriptRoot 'install-windows-docker.ps1') -Bundle $Bundle -Install $Install -Dev
exit $LASTEXITCODE
