<#
.SYNOPSIS
  IDCP directly on Windows (no Docker), in one command: every step of install\windows.md, part B.
  Works without internet: everything comes from the kit (idcp-onprem-<version> or idcp-devkit-<version>).

  It is meant for developing and trying IDCP on one PC: runs do their work inside the API (no Ray), and cold and
  warm storage are plain folders. At the end MongoDB, the search node, the API and the web app each run in their
  own window.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install-windows-native.ps1
  powershell -ExecutionPolicy Bypass -File install-windows-native.ps1 -Kit E:\idcp-onprem-1.0.0 -Install D:\idcp
  powershell -ExecutionPolicy Bypass -File install-windows-native.ps1 -NoSearch          # without the search node

  The script can be run again: a step that is already done is skipped, and keys that exist are kept. Run it again
  after a restart of the computer to start IDCP (or use tools\native\start-windows.ps1).
#>
param(
  # the unpacked kit (default: the kit this script is in, else C:\idcp-kit)
  [string]$Kit = '',
  # where IDCP goes: the project in <Install>\IDCP, the programs in <Install>\programs, the data in <Install>\data
  [string]$Install = 'C:\idcp',
  # do not set up or start the search node (search then runs on MongoDB; content search is off)
  [switch]$NoSearch,
  # the search node's Java memory (lower it to 512m on a PC with 8 GB)
  [string]$SearchHeap = '1g',
  # the ports, for a PC where the usual ones are taken
  [int]$ApiPort = 8000,
  [int]$MongoPort = 27027,
  [int]$SearchPort = 9201,
  [int]$WebPort = 5280,
  # development: the API restarts by itself after every change in server\src
  [switch]$Watch
)
. (Join-Path $PSScriptRoot 'lib.ps1')
$Kit = Find-Kit $Kit
$App = Join-Path $Install 'IDCP'
$Programs = Join-Path $Install 'programs'
$Data = Join-Path $Install 'data'
$Win = Join-Path $Kit 'installers\windows'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

Say '1/9 Check the kit'
Need-InKit $Kit @('VERSION', 'installers\windows\mongodb-windows-*.zip', 'wheels\windows', 'wheels\requirements-base.txt', 'npm-cache')
if (-not ((Test-Path (Join-Path $Kit 'app\server')) -or (Test-Path (Join-Path $Kit 'source\idcp.git.bundle')))) { Stop-Install "the kit has no app folder and no source\idcp.git.bundle (looked in $Kit)" }
if (-not $NoSearch) { Need-InKit $Kit @('installers\windows\elasticsearch-*-windows-x86_64.zip', 'installers\windows\analysis-icu-*.zip') }
Ok "kit: $Kit (IDCP $((Get-Content (Join-Path $Kit 'VERSION') -TotalCount 1).Trim())); install folder: $Install"

Say '2/9 Node.js, Python and the Visual C++ runtime'
# an installer runs without questions only from a PowerShell that was started "as administrator"
# (the release kit keeps the installers in installers\windows; the development kit has Node.js and Python in node\ and python\)
function Install-Quiet([string]$name, [string]$pattern, [string[]]$arguments) {
  $path = Find-InKit $Kit @("installers\windows\$pattern", "node\$pattern", "python\$pattern")
  if (-not $path) { Stop-Install "$name is not installed, and the kit has no $pattern (looked in installers\windows, node, python)" }
  $file = Get-Item $path
  if (-not $isAdmin) { Stop-Install "$name is not installed. Either double-click $($file.FullName) and finish its installer, or run this script from a PowerShell started as administrator (it then installs $name itself). Then run this script again, in a NEW PowerShell window." }
  Write-Host "  installing $name ..."
  if ($file.Extension -eq '.msi') { $p = Start-Process msiexec.exe -ArgumentList (@('/i', "`"$($file.FullName)`"") + $arguments) -Wait -PassThru }
  else { $p = Start-Process $file.FullName -ArgumentList $arguments -Wait -PassThru }
  if (@(0, 1638, 3010) -notcontains $p.ExitCode) { Stop-Install "installing $name failed (exit code $($p.ExitCode)): double-click $($file.FullName) to see why" }
  # programs installed a moment ago are found without opening a new window
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
$vc = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
if (-not ($vc -and $vc.Installed -eq 1)) { Install-Quiet 'the Visual C++ runtime' 'vc_redist.x64.exe' @('/install', '/quiet', '/norestart') }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Install-Quiet 'Node.js' 'node-v*-x64.msi' @('/qn', '/norestart') }
# Python 3.12: "py -3.12" or python on the PATH
$python = ''
foreach ($try in @(@('py', '-3.12'), @('python'))) {
  $exe = $try[0]; $rest = @($try | Select-Object -Skip 1)
  if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
  $found = ''
  try { $found = & $exe @rest -c "import sys; print(sys.executable if sys.version_info[:2] == (3, 12) else '')" 2>$null } catch { }
  if ($found) { $python = "$found".Trim(); break }
}
if (-not $python) {
  Install-Quiet 'Python 3.12' 'python-3.12.*-amd64.exe' @('/quiet', 'InstallAllUsers=1', 'PrependPath=1', 'Include_launcher=1')
  $python = (& py -3.12 -c "import sys; print(sys.executable)").Trim()
}
foreach ($tool in 'node', 'npm') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Stop-Install "$tool is not found: close this window, open a NEW PowerShell window and run this script again" }
}
Ok "Node.js $(node --version), Python at $python"

Say "3/9 Copy the project to $App"
Copy-Project $Kit $App
foreach ($d in 'mongo', 'cold', 'warm', 'hot', 'search') { New-Item -ItemType Directory -Force (Join-Path $Data $d) | Out-Null }
New-Item -ItemType Directory -Force $Programs | Out-Null

Say "4/9 Unpack MongoDB and the search node into $Programs (a few minutes)"
function Expand-Program([string]$name, [string]$zipPattern, [string]$madePattern) {
  $dest = Join-Path $Programs $name
  if (Test-Path $dest) { Ok "$name is there already"; return }
  $zip = Get-Item (Join-Path $Win $zipPattern) | Select-Object -First 1
  # tar.exe (part of Windows 10 and 11) unpacks much faster than Expand-Archive
  if (Get-Command tar.exe -ErrorAction SilentlyContinue) { Run "unpacking $($zip.Name)" { tar.exe -xf $zip.FullName -C $Programs } }
  else { Expand-Archive $zip.FullName $Programs }
  Rename-Item (Get-Item (Join-Path $Programs $madePattern) | Select-Object -First 1).FullName $name
  Ok $name
}
Expand-Program 'mongodb' 'mongodb-windows-*.zip' 'mongodb-win32-*'
if (-not $NoSearch) {
  Expand-Program 'elasticsearch' 'elasticsearch-*-windows-x86_64.zip' 'elasticsearch-[0-9]*'
  $es = Join-Path $Programs 'elasticsearch'
  if (Test-Path (Join-Path $es 'plugins\analysis-icu')) { Ok 'the ICU plugin is installed already' }
  else {
    $icu = 'file:///' + (Get-Item (Join-Path $Win 'analysis-icu-*.zip') | Select-Object -First 1).FullName.Replace('\', '/')
    Run 'installing the ICU plugin' { & (Join-Path $es 'bin\elasticsearch-plugin.bat') install --batch $icu }
  }
  $yml = Join-Path $es 'config\elasticsearch.yml'
  if (Select-String -Path $yml -Pattern '^# IDCP$' -Quiet) { Ok 'elasticsearch.yml has the IDCP settings already' }
  else {
    Add-Content -Encoding ascii $yml @"

# IDCP
discovery.type: single-node
xpack.security.enabled: false
xpack.ml.enabled: false
network.host: 127.0.0.1
http.port: $SearchPort
path.data: $((Join-Path $Data 'search').Replace('\', '/'))
"@
  }
  $heap = Join-Path $es 'config\jvm.options.d\heap.options'
  if (-not (Test-Path $heap)) { Set-Content -Encoding ascii $heap "-Xms$SearchHeap", "-Xmx$SearchHeap" }
}

Say '5/9 Install the Python packages (a few minutes)'
Set-Location $App
$py = Join-Path $App 'runtime\.venv\Scripts\python.exe'
# a Python environment points at the Python that made it (runtime\.venv\pyvenv.cfg, "home = C:\Users\<who>\...").
# One copied from another PC or user does not start here: make it again from this PC's Python.
if ((Test-Path $py) -and -not (Test-Quiet { & $py -c 'import sys' })) {
  Note 'runtime\.venv was made on another PC or by another user: making it again'
  Remove-Item -Recurse -Force (Join-Path $App 'runtime\.venv')
}
if (-not (Test-Path $py)) { Run 'making the Python environment' { & $python -m venv (Join-Path $App 'runtime\.venv') } }
$wheels = Join-Path $Kit 'wheels\windows'
Run 'installing the Python packages' { & $py -m pip install --quiet --disable-pip-version-check --no-index --find-links $wheels -r (Join-Path $Kit 'wheels\requirements-base.txt') }
$marker = Join-Path $App 'runtime\.venv\.idcp-optional'
if (-not (Test-Path $marker)) {
  # more data sources and the text operators; one that has no Windows version is skipped
  foreach ($pkg in (Get-Content (Join-Path $Kit 'wheels\requirements-optional.txt') | Where-Object { $_.Trim() })) {
    if (-not (Test-Quiet { & $py -m pip install --quiet --disable-pip-version-check --no-index --find-links $wheels $pkg })) { Note "optional Python package skipped: $pkg" }
  }
  Set-Content -Encoding ascii $marker 'done'
}
Run 'checking the Python packages' { & $py -c "import fsspec, pymongo, yaml, pypdf" }
Ok 'Python packages'

Say '6/9 Check the npm packages'
foreach ($part in 'server', 'frontend') {
  if (Test-Path (Join-Path $App "$part\node_modules")) { Ok "$part\node_modules is there" }
  else {
    Push-Location (Join-Path $App $part)
    try { Run "npm ci ($part)" { npm ci --offline --cache (Join-Path $Kit 'npm-cache') --no-audit --no-fund --no-update-notifier --logs-max=0 } }
    finally { Pop-Location }
  }
}

Say '7/9 Write the settings and the keys (server\.env)'
$envFile = Join-Path $App 'server\.env'
Set-Keys $envFile
$searchUrl = "http://127.0.0.1:$SearchPort"; if ($NoSearch) { $searchUrl = '' }
$settings = [ordered]@{
  PORT                     = "$ApiPort"
  IDFP_MONGO_URI           = "mongodb://127.0.0.1:$MongoPort/idfp"
  IDFP_DRIVER_LAUNCHER     = 'subprocess'
  IDFP_API_URL_FOR_WORKERS = "http://127.0.0.1:$ApiPort"
  IDFP_TIMEZONE            = 'UTC'
  IDFP_SEED_COLD_PATH      = (Join-Path $Data 'cold').Replace('\', '/')
  IDFP_SEED_WARM_PATH      = (Join-Path $Data 'warm').Replace('\', '/')
  IDFP_SEED_HOT_PATH       = (Join-Path $Data 'hot').Replace('\', '/')
  IDFP_SEED_DEMO_MONGO     = "mongodb://127.0.0.1:$MongoPort"
}
foreach ($k in $settings.Keys) { [void](Set-EnvKey $envFile $k $settings[$k]) }
# the search node's address may be empty on purpose (-NoSearch), so it is written only when the line is missing
if (-not (Get-Content $envFile | Where-Object { $_ -match '^IDFP_SEARCH_URL=' })) { Add-Content -Encoding ascii $envFile "IDFP_SEARCH_URL=$searchUrl" }
Ok "settings in $envFile"

Say '8/9 Start IDCP (each part opens its own window)'
$start = @{ Base = $Install; WebPort = $WebPort }
if ($NoSearch) { $start.NoSearch = $true }
if ($Watch) { $start.Watch = $true }
& (Join-Path $App 'tools\native\start-windows.ps1') @start
$seeded = Join-Path $Data '.seeded'
if (Test-Path $seeded) { Ok "the seed ran before (to run it again: delete $seeded)" }
else {
  Write-Host '  running the seed (operators, flows, demo data, accounts)...'
  Push-Location (Join-Path $App 'server')
  try { Run 'the seed' { node src/scripts/seed.js | Select-Object -Last 5 } } finally { Pop-Location }
  Set-Content -Encoding ascii $seeded 'done'
}

Say '9/9 Check'
Run 'the check list' { node (Join-Path $PSScriptRoot 'check.mjs') "http://localhost:$ApiPort" }
if (-not $NoSearch) {
  Wait-Until "the search node (port $SearchPort; look at the window 'IDCP search')" 180 { Test-Url "http://127.0.0.1:$SearchPort" }
  Ok 'the search node answers'
}
Wait-Until "the web app at http://localhost:$WebPort" 60 { Test-Url "http://127.0.0.1:$WebPort" }
Ok 'the web app answers'

Write-Host @"

IDCP is running.

  Open            http://localhost:$WebPort
  Sign in         admin / admin1234
  The code        $App   (server\, runtime\, frontend\src\)

Next:
  1. Change the admin password: the round initial at the top right, then Account, then Password.
  2. To stop IDCP, close its four windows. The data stays in $Data.
  3. To start it again (also after a restart of the computer), run this script again.
  4. Developing, tests and problems: install\windows.md, steps B9 and B10.
     Dashboard > Ray workers shows "not reachable" here: that is expected without Docker.
"@ -ForegroundColor Green
