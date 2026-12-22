<#
.SYNOPSIS
  Makes the three keys every IDCP installation needs and writes them into an env file. A key that is in the file
  already is kept: the script never shows or replaces one.

    IDFP_SECRET_KEY     master key for stored passwords and keys (keep a copy somewhere safe, apart from backups)
    IDFP_JWT_SECRET     signs the sign-in tokens
    IDFP_WORKER_TOKEN   the run drivers' token

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\make-secrets.ps1               # .env in the current folder
  powershell -ExecutionPolicy Bypass -File scripts\make-secrets.ps1 -File C:\idcp\IDCP\.env
#>
param([string]$File = '.env')
$ErrorActionPreference = 'Stop'
$lines = @()
if (Test-Path $File) { $lines = @(Get-Content $File) }
foreach ($key in 'IDFP_SECRET_KEY', 'IDFP_JWT_SECRET', 'IDFP_WORKER_TOKEN') {
  if ($lines | Where-Object { $_ -match "^$key=.+" }) { Write-Host "  $key is set already (kept)"; continue }
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $value = [Convert]::ToBase64String($bytes)
  $found = $false
  $lines = @($lines | ForEach-Object { if ($_ -match "^$key=") { $found = $true; "$key=$value" } else { $_ } })
  if (-not $found) { $lines += "$key=$value" }
  Write-Host "  $key made"
}
# without a byte order mark: Docker and Node.js read the file as it is
$full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($File)
[IO.File]::WriteAllLines($full, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
Write-Host "The keys are in $full"
