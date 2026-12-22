# Loaded by make-release.ps1 and make-devkit.ps1: runs one of the .sh scripts of this folder in Git Bash.
# (bash.exe in C:\Windows\System32 is another program: WSL.)
function Find-GitBash() {
  $places = @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe", "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe")
  $git = Get-Command git.exe -ErrorAction SilentlyContinue
  if ($git) { $places = @(Join-Path (Split-Path (Split-Path $git.Source -Parent) -Parent) 'bin\bash.exe') + $places }
  foreach ($p in $places) { if ($p -and (Test-Path $p)) { return $p } }
  throw 'Git for Windows is not installed (its Git Bash runs the release scripts): install it from https://git-scm.com/download/win'
}
# Invoke-ReleaseScript <name.sh> <arguments>: folders are given with / so that bash reads them right
function Invoke-ReleaseScript([string]$name, [string[]]$arguments) {
  $bash = Find-GitBash
  & $bash (Join-Path $PSScriptRoot $name).Replace('\', '/') @arguments  | Out-Host      # (what it prints is shown, not returned)
  return $LASTEXITCODE
}
