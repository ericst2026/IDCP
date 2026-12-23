<#
.SYNOPSIS
  Fills the download folder of the IDCP kits: everything the release kit and the development kit take from the
  internet (installers, programs, RPM packages, npm and Python packages). Run it on a Windows PC WITH internet
  access and Docker Desktop. The kits themselves are made from this folder and the images by
  tools\release\make-release.ps1 and make-devkit.ps1.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\offline\pack.ps1
  powershell -ExecutionPolicy Bypass -File tools\offline\pack.ps1 -Out E:\idcp-offline
  powershell -ExecutionPolicy Bypass -File tools\offline\pack.ps1 -Only Npm,Python      # only some parts
  powershell -ExecutionPolicy Bypass -File tools\offline\pack.ps1 -WithTestSystems      # + the connector test databases

  A file that is already in the folder is not downloaded again, and a download that broke off goes on where it
  stopped: the script can be run again after a network error. What each part is for: install/offline-bundle.md
#>
param(
  [string]$Out = '',
  # Npm, Python, Windows, Linux, K8s, Tools, Models, Ubuntu (empty: all)
  [string[]]$Only = @(),
  # models for the GPU operators (text_models), from Hugging Face: <repository>=<folder name under models\>
  # Ubuntu release name of the Ray machines (install/ray-cluster.md): noble = 24.04, jammy = 22.04
  [string]$UbuntuName = 'noble',
  [string[]]$Models = @('sentence-transformers/all-MiniLM-L6-v2=all-MiniLM-L6-v2', 'HuggingFaceFW/fineweb-edu-classifier=fineweb-edu-classifier'),
  # also save the images of the connector test systems (PostgreSQL, Kafka, ...) into images\: about 15 GB more
  [switch]$WithTestSystems,
  # the Linux the RPM packages are made for: a container image of a CentOS 8 compatible Linux (CentOS 8's own
  # package servers are closed). The Python wheels are built in $WheelImage (glibc 2.28, as on CentOS 8).
  [string]$LinuxImage = 'almalinux:8',
  [string]$WheelImage = 'quay.io/pypa/manylinux_2_28_x86_64',
  # the Linux line of the MongoDB download (rhel8 for CentOS 8, rhel90 for CentOS Stream 9)
  [string]$MongoLinux = 'rhel8',
  # el8 for CentOS 8, el9 for CentOS Stream 9
  [string]$El = 'el8',
  [string]$NodeLine = 'latest-v22.x',
  [string]$PythonVersion = '3.12.10',
  [string]$MongoVersion = '7.0.14',
  [string]$MongoshVersion = '2.3.1',
  [string]$ElasticVersion = '8.15.3',
  [string]$K3sVersion = 'v1.31.4+k3s1'
)

$ErrorActionPreference = 'Stop'
$Only = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })   # -File passes "A,B" as one text
$known = 'Npm', 'Python', 'Windows', 'Linux', 'K8s', 'Tools', 'Models', 'Ubuntu'
foreach ($o in $Only) { if ($known -notcontains $o) { throw "unknown part '$o': use $($known -join ', ')" } }
$ProgressPreference = 'SilentlyContinue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $Out) { $Out = Join-Path (Split-Path $Root -Parent) 'idcp-offline' }
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$Problems = New-Object System.Collections.ArrayList

$Part = ''
# is this part asked for? The warnings that follow are noted under its name
function Want($part) {
  if (($Only.Count -ne 0) -and ($Only -notcontains $part)) { return $false }
  $script:Part = $part
  return $true
}
function Say($text) { Write-Host "`n=== $text" -ForegroundColor Cyan }
function Problem($text) { Write-Host "WARNING: $text" -ForegroundColor Yellow; [void]$Problems.Add("[$Part] $text") }
function New-Dir($path) { New-Item -ItemType Directory -Force $path | Out-Null; return $path }
# run a program; a non-zero exit code stops the script (or only warns, with -Soft)
function Run([string]$what, [scriptblock]$cmd, [switch]$Soft) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { if ($Soft) { Problem "$what failed (exit code $LASTEXITCODE)" } else { throw "$what failed (exit code $LASTEXITCODE)" } }
}
# run a program without showing what it prints: true when it ends without an error. (Under 'Stop', Windows PowerShell
# 5.1 makes a script error of anything a program writes to its error output once that output is redirected.)
function Test-Quiet([scriptblock]$cmd) {
  $ErrorActionPreference = 'Continue'
  & $cmd *> $null
  return ($LASTEXITCODE -eq 0)
}
# download one file unless it is already there. A download that broke off goes on where it stopped (--continue-at),
# also in the next run of the script: the unfinished file stays as <name>.part
function Get-File([string]$url, [string]$dest, [switch]$Soft) {
  if (Test-Path $dest) { Write-Host "have  $(Split-Path $dest -Leaf)"; return }
  Write-Host "get   $url"
  curl.exe -L --fail --silent --show-error --retry 5 --continue-at - -o "$dest.part" $url
  if ($LASTEXITCODE -eq 33) {   # this server cannot continue a download: from the start
    Remove-Item "$dest.part" -ErrorAction SilentlyContinue
    curl.exe -L --fail --silent --show-error --retry 5 -o "$dest.part" $url
  }
  if ($LASTEXITCODE -ne 0) {
    if ($Soft) { Problem "could not download $url" } else { throw "could not download $url" }
    return
  }
  Move-Item -Force "$dest.part" $dest
}
# is a file like this in the folder already? (then the question "which is the newest" is not asked again)
function Test-Have([string]$dir, [string]$like) {
  $have = Get-Item (Join-Path $dir $like) -ErrorAction SilentlyContinue | Where-Object { $_.Extension -ne '.part' } | Select-Object -First 1
  if ($have) { Write-Host "have  $($have.Name)"; return $true }
  return $false
}
# download the file an address passes on to (the newest one), under the name it has there
function Get-Latest([string]$url, [string]$dir, [string]$like) {
  if (Test-Have $dir $like) { return }
  $final = curl.exe --silent --location --head --output NUL --write-out '%{url_effective}' $url
  $name = @(([uri]::UnescapeDataString("$final") -split '[/?]') | Where-Object { $_ -like $like }) | Select-Object -Last 1
  if (-not $name) { Problem "could not find the name of the file behind $url"; return }
  Get-File $final (Join-Path $dir $name) -Soft
}
# the download address of a file in a GitHub project's latest release, by a pattern on its name
function Get-ReleaseAsset([string]$repo, [string]$pattern) {
  try {
    $rel = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest" -Headers @{ 'User-Agent' = 'idcp-offline-pack' } -TimeoutSec 900   # a long list on a slow connection
    $asset = $rel.assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
    if ($asset) { return $asset }
  } catch { }
  Problem "could not find a file like '$pattern' in the latest release of $repo"
  return $null
}
function Need-Docker() {
  if (-not (Test-Quiet { docker info })) { throw 'Docker is not running: start Docker Desktop and wait for "Engine running"' }
}

# The project itself and IDCP's images are not handled here: tools\release\make-release.sh and make-devkit.sh put
# them into the kits (the source from git, the images with "docker save").

# ---------------------------------------------------------------- the connector test systems (only when asked for)
if ($WithTestSystems) {
  $script:Part = 'Images'
  Say 'Images: the connector test systems into images\idcp-test-systems.tar'
  Need-Docker
  $images = New-Dir (Join-Path $Out 'images')
  Push-Location $Root
  try {
    $profiles = @('connectors', 'c-db', 'c-misc', 'c-oracle', 'c-milvus', 'c-hdfs') | ForEach-Object { '--profile'; $_ }
    $all = docker compose @profiles config --images
    $test = @($all | Where-Object { $_ -and ($_ -notmatch '^idcp-') -and ($_ -ne 'mongo:7') -and ($_ -notmatch '^bitnamilegacy/minio') } | Sort-Object -Unique)
    $got = @()
    foreach ($i in $test) {
      docker pull $i
      if ($LASTEXITCODE -eq 0) { $got += $i } else { Problem "could not pull $i (left out)" }
    }
    Run 'saving the test systems' { docker save -o (Join-Path $images 'idcp-test-systems.tar') $got }
    Set-Content -Encoding ascii (Join-Path $images 'idcp-test-systems.txt') $got
  } finally { Pop-Location }
}

# ---------------------------------------------------------------- npm packages (web app, server)
if (Want 'Npm') {
  Say 'Npm: every package the web app and the server need, for Windows and for Linux, into npm-cache'
  $cache = New-Dir (Join-Path $Out 'npm-cache')
  $work = New-Dir (Join-Path $Out '.work-npm')
  foreach ($part in @('frontend', 'server')) {
    $w = New-Dir (Join-Path $work $part)
    Copy-Item (Join-Path $Root "$part\package.json"), (Join-Path $Root "$part\package-lock.json") $w -Force
  }
  if (Get-Command npm -ErrorAction SilentlyContinue) {
    foreach ($part in @('frontend', 'server')) {
      Push-Location (Join-Path $work $part)
      try { Run "npm ci ($part, Windows)" { npm ci --cache $cache --ignore-scripts --no-audit --no-fund --loglevel=error } }
      finally { Pop-Location }
    }
  } else { Problem 'npm is not installed on this PC: the Windows packages were not added to npm-cache' }
  Need-Docker
  $sh = 'set -e; for p in frontend server; do cd /w/$p; rm -rf node_modules; npm ci --cache /cache --ignore-scripts --no-audit --no-fund --loglevel=error; done'
  Run 'npm ci (Linux)' { docker run --rm -v "${cache}:/cache" -v "${work}:/w" node:22-bookworm-slim sh -c $sh }
  Remove-Item -Recurse -Force $work
}

# ---------------------------------------------------------------- Python packages
function Read-Requirements([string]$file) {
  return @(Get-Content $file | ForEach-Object { ($_ -split '\s+#')[0].Trim() } | Where-Object { $_ -and ($_ -notmatch '^#') })
}
# Ray itself and the libraries of the Ray images (runtime\requirements-ray.txt)
$PyOptional = @('ray[default]==2.49.2') + (Read-Requirements (Join-Path $Root 'runtime\requirements-ray.txt'))
if (Want 'Python') {
  $py = New-Dir (Join-Path $Out 'python')
  # on a slow connection pip waits longer and tries more often: a page it could not read would look like a missing package
  $pipEnv = @{ PIP_DEFAULT_TIMEOUT = '120'; PIP_RETRIES = '10'; PIP_DISABLE_PIP_VERSION_CHECK = '1' }
  foreach ($k in $pipEnv.Keys) { Set-Item "Env:$k" $pipEnv[$k] }
  $base = @('pip', 'setuptools>=68', 'wheel', 'pyyaml>=6', 'httpx>=0.27', 'fsspec>=2024.6', 's3fs>=2024.6', 'pymongo>=4.8', 'tzdata', 'pytest>=8', 'pypdf>=4')
  $connectors = Read-Requirements (Join-Path $Root 'runtime\requirements-connectors.txt')
  $extra = Read-Requirements (Join-Path $Root 'runtime\requirements-connectors-extra.txt')
  Set-Content -Encoding ascii (Join-Path $py 'requirements-base.txt') ($base + $connectors)
  Set-Content -Encoding ascii (Join-Path $py 'requirements-optional.txt') ($extra + $PyOptional)

  Say 'Python: wheels for Windows (Python 3.12) into python\wheels-windows'
  $python = Join-Path $Root 'runtime\.venv\Scripts\python.exe'
  if (-not (Test-Path $python)) { $python = (Get-Command python -ErrorAction SilentlyContinue).Source }
  if ($python -and ((& $python -c "import sys; print('%d.%d' % sys.version_info[:2])") -eq '3.12')) {
    $wheels = New-Dir (Join-Path $py 'wheels-windows')
    & $python -m pip download --quiet --only-binary=:all: --dest $wheels -r (Join-Path $py 'requirements-base.txt')
    if ($LASTEXITCODE -ne 0) {
      Write-Host 'not all at once: one by one'
      foreach ($pkg in ($base + $connectors)) {
        & $python -m pip download --quiet --only-binary=:all: --dest $wheels $pkg
        if ($LASTEXITCODE -ne 0) { Problem "no Windows wheel for $pkg" }
      }
    }
    foreach ($pkg in ($extra + $PyOptional)) {
      & $python -m pip download --quiet --only-binary=:all: --dest $wheels $pkg
      if ($LASTEXITCODE -ne 0) { Problem "no Windows wheel for $pkg (optional)" }
    }
    $global:LASTEXITCODE = 0
  } else { Problem 'Python 3.12 was not found (runtime\.venv or python on PATH): python\wheels-windows was not made' }

  Say "Python: wheels for Linux (built in $WheelImage) into python\wheels-linux"
  Need-Docker
  New-Dir (Join-Path $py 'wheels-linux') | Out-Null
  $pipArgs = $pipEnv.Keys | ForEach-Object { '-e'; "$_=$($pipEnv[$_])" }
  Run 'building the Linux wheels' { docker run --rm @pipArgs -v "${py}:/out" -v "${PSScriptRoot}:/tools:ro" $WheelImage bash /tools/linux-wheels.sh } -Soft
  # the packages it could not make (linux-wheels.sh writes them here)
  $missing = Join-Path $py 'wheels-linux-missing.txt'
  if (Test-Path $missing) { Get-Content $missing | ForEach-Object { Problem $_ }; Remove-Item $missing }
}

# ---------------------------------------------------------------- installers for Windows
if (Want 'Windows') {
  Say 'Windows: installers and programs into windows\'
  $win = New-Dir (Join-Path $Out 'windows')
  $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$NodeLine/SHASUMS256.txt").Content
  $msi = ([regex]'node-v[\d.]+-x64\.msi').Match($sums).Value
  Get-File "https://nodejs.org/dist/$NodeLine/$msi" (Join-Path $win $msi)
  Get-File "https://www.python.org/ftp/python/$PythonVersion/python-$PythonVersion-amd64.exe" (Join-Path $win "python-$PythonVersion-amd64.exe")
  Get-File 'https://aka.ms/vs/17/release/vc_redist.x64.exe' (Join-Path $win 'vc_redist.x64.exe')
  Get-File 'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe' (Join-Path $win 'Docker Desktop Installer.exe')
  if (-not (Test-Have $win 'wsl.*x64.msi')) {
    $a = Get-ReleaseAsset 'microsoft/WSL' '^wsl\..*\.x64\.msi$'
    if ($a) { Get-File $a.browser_download_url (Join-Path $win $a.name) -Soft }
  }
  # for IDCP without Docker
  Get-File "https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-$MongoVersion.zip" (Join-Path $win "mongodb-windows-x86_64-$MongoVersion.zip")
  Get-File "https://downloads.mongodb.com/compass/mongosh-$MongoshVersion-win32-x64.zip" (Join-Path $win "mongosh-$MongoshVersion-win32-x64.zip")
  Get-File "https://artifacts.elastic.co/downloads/elasticsearch/elasticsearch-$ElasticVersion-windows-x86_64.zip" (Join-Path $win "elasticsearch-$ElasticVersion-windows-x86_64.zip")
  Get-File "https://artifacts.elastic.co/downloads/elasticsearch-plugins/analysis-icu/analysis-icu-$ElasticVersion.zip" (Join-Path $win "analysis-icu-$ElasticVersion.zip")
}

# ---------------------------------------------------------------- packages and programs for CentOS
if (Want 'Linux') {
  Say "Linux: Docker and the other RPM packages (from $LinuxImage), Node.js, MongoDB, MinIO, Elasticsearch into linux\"
  $lin = New-Dir (Join-Path $Out 'linux')
  $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$NodeLine/SHASUMS256.txt").Content
  $tar = ([regex]'node-v[\d.]+-linux-x64\.tar\.xz').Match($sums).Value
  Get-File "https://nodejs.org/dist/$NodeLine/$tar" (Join-Path $lin $tar)
  Get-File "https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-$MongoLinux-$MongoVersion.tgz" (Join-Path $lin "mongodb-linux-x86_64-$MongoLinux-$MongoVersion.tgz")
  # Python 3.12 as one folder that runs on any Linux since glibc 2.17 (CentOS 8 has no Python 3.12 package)
  if (-not (Test-Have $lin 'cpython-3.12.*-x86_64-unknown-linux-gnu-install_only.tar.gz')) {
    $a = Get-ReleaseAsset 'astral-sh/python-build-standalone' '^cpython-3\.12\.\d+\+\d+-x86_64-unknown-linux-gnu-install_only\.tar\.gz$'
    if ($a) { Get-File $a.browser_download_url (Join-Path $lin $a.name) -Soft }
  }
  Get-File "https://downloads.mongodb.com/compass/mongosh-$MongoshVersion-linux-x64.tgz" (Join-Path $lin "mongosh-$MongoshVersion-linux-x64.tgz")
  Get-File "https://artifacts.elastic.co/downloads/elasticsearch/elasticsearch-$ElasticVersion-linux-x86_64.tar.gz" (Join-Path $lin "elasticsearch-$ElasticVersion-linux-x86_64.tar.gz")
  Get-File "https://artifacts.elastic.co/downloads/elasticsearch-plugins/analysis-icu/analysis-icu-$ElasticVersion.zip" (Join-Path $lin "analysis-icu-$ElasticVersion.zip")
  Need-Docker
  # MinIO no longer publishes its programs: take them out of the image IDCP uses
  if (-not (Test-Path (Join-Path $lin 'minio'))) {
    if (-not (Test-Quiet { docker image inspect bitnamilegacy/minio:2025.4.22 })) { Run 'pulling MinIO' { docker pull bitnamilegacy/minio:2025.4.22 } }
    $c = docker create bitnamilegacy/minio:2025.4.22
    Run 'copying minio' { docker cp "${c}:/opt/bitnami/minio/bin/minio" (Join-Path $lin 'minio') }
    Run 'copying mc' { docker cp "${c}:/opt/bitnami/minio-client/bin/mc" (Join-Path $lin 'mc') }
    docker rm $c | Out-Null
  }
  New-Dir (Join-Path $lin 'rpms') | Out-Null
  Run 'downloading the RPM packages' { docker run --rm -v "${lin}:/out" -v "${PSScriptRoot}:/tools:ro" $LinuxImage bash /tools/linux-rpms.sh } -Soft
}

# ---------------------------------------------------------------- Kubernetes (k3s) for a machine without a cluster
if (Want 'K8s') {
  Say "K8s: k3s $K3sVersion (a small Kubernetes) with its images into k8s\"
  $k8s = New-Dir (Join-Path $Out 'k8s')
  $v = [uri]::EscapeDataString($K3sVersion)
  Get-File "https://github.com/k3s-io/k3s/releases/download/$v/k3s" (Join-Path $k8s 'k3s')
  Get-File "https://github.com/k3s-io/k3s/releases/download/$v/k3s-airgap-images-amd64.tar.zst" (Join-Path $k8s 'k3s-airgap-images-amd64.tar.zst')
  Get-File 'https://get.k3s.io' (Join-Path $k8s 'install.sh')
  if (-not (Test-Have $k8s "k3s-selinux-*.$El.noarch.rpm")) {
    $a = Get-ReleaseAsset 'k3s-io/k3s-selinux' "$El\.noarch\.rpm`$"
    if ($a) { Get-File $a.browser_download_url (Join-Path $k8s $a.name) -Soft }
  }
}

# ---------------------------------------------------------------- tools for developers (the development kit)
if (Want 'Tools') {
  Say 'Tools: Git for Windows and Visual Studio Code into tools\'
  $tools = New-Dir (Join-Path $Out 'tools')
  if (-not (Test-Have $tools 'Git-*-64-bit.exe')) {
    $a = Get-ReleaseAsset 'git-for-windows/git' '^Git-[\d.]+-64-bit\.exe$'
    if ($a) { Get-File $a.browser_download_url (Join-Path $tools $a.name) -Soft }
  }
  Get-Latest 'https://update.code.visualstudio.com/latest/win32-x64/stable' $tools 'VSCodeSetup-x64-*.exe'
  Get-Latest 'https://update.code.visualstudio.com/latest/linux-rpm-x64/stable' $tools 'code-*.x86_64.rpm'
}

# ---------------------------------------------------------------- models for the GPU operators
# Each into models\<folder>: the weights (safetensors), configuration and tokenizer files, nothing else (no ONNX,
# OpenVINO or old .bin copies). After the install they are uploaded to IDCP storage (cold:/models/<folder>).
# HF_HUB_DISABLE_XET: the plain download; the newer Xet transfer stalled at 0 bytes on a slow connection.
if (Want 'Models') {
  Say 'Models for the GPU operators into models\'
  Need-Docker
  $models = New-Dir (Join-Path $Out 'models')
  $Models = @($Models | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  foreach ($m in $Models) {
    $repo, $name = $m -split '=', 2
    if (-not $name) { $name = ($repo -split '/')[-1] }
    if (Test-Path (Join-Path $models "$name\config.json")) { Write-Host "  $name is there"; continue }
    $py = "from huggingface_hub import snapshot_download; snapshot_download('$repo', local_dir='/models/$name', allow_patterns=['*.json', '*.txt', '*.safetensors', '*.model', '1_Pooling/*'], ignore_patterns=['onnx/*', 'openvino/*'])"
    Run "downloading the model $repo" { docker run --rm -e HF_HUB_DISABLE_XET=1 -v "${models}:/models" python:3.12-slim sh -c "pip install -q huggingface_hub && python -c `"$py`"" } -Soft
    Remove-Item -Recurse -Force (Join-Path $models "$name\.cache") -ErrorAction SilentlyContinue
  }
}

# ---------------------------------------------------------------- Docker and the NVIDIA Container Toolkit for Ubuntu
# For Ray machines without internet (install/ray-cluster.md, steps 2 and 3): the newest .deb of each package.
if (Want 'Ubuntu') {
  Say "Docker and the NVIDIA Container Toolkit for Ubuntu ($UbuntuName) into ubuntu\"
  # the newest file of a package from a list of names: sorted by the version after the first "_"
  function Newest($names, $pkg) {
    $names | Where-Object { $_ -like "$($pkg)_*" } |
      Sort-Object { try { [version](($_ -replace '^[^_]+_', '') -replace '[^0-9.].*$', '') } catch { [version]'0.0' } } |
      Select-Object -Last 1
  }
  $deb = New-Dir (Join-Path $Out 'ubuntu\docker')
  $base = "https://download.docker.com/linux/ubuntu/dists/$UbuntuName/pool/stable/amd64"
  $list = [regex]::Matches((Invoke-WebRequest -UseBasicParsing "$base/").Content, 'href="([^"]+\.deb)"') | ForEach-Object { $_.Groups[1].Value }
  foreach ($p in 'containerd.io', 'docker-ce', 'docker-ce-cli', 'docker-buildx-plugin', 'docker-compose-plugin') {
    $f = Newest $list $p
    if ($f) { if (-not (Test-Path (Join-Path $deb $f))) { Get-File "$base/$f" (Join-Path $deb $f) -Soft } } else { Problem "no $p package for $UbuntuName" }
  }
  $nv = New-Dir (Join-Path $Out 'ubuntu\nvidia')
  $nbase = 'https://nvidia.github.io/libnvidia-container/stable/deb/amd64'
  $raw = (Invoke-WebRequest -UseBasicParsing "$nbase/Packages").Content
  if ($raw -is [byte[]]) { $raw = [Text.Encoding]::UTF8.GetString($raw) }   # served as a binary type: bytes, not text
  $nlist = [regex]::Matches($raw, '(?m)^Filename: \./(\S+?)\s*$') | ForEach-Object { $_.Groups[1].Value }
  foreach ($p in 'libnvidia-container1', 'libnvidia-container-tools', 'nvidia-container-toolkit-base', 'nvidia-container-toolkit') {
    $f = Newest $nlist $p
    if ($f) { if (-not (Test-Path (Join-Path $nv $f))) { Get-File "$nbase/$f" (Join-Path $nv $f) -Soft } } else { Problem "no $p package" }
  }
}

# ---------------------------------------------------------------- the list of what is in the folder
Say 'Contents'
$lines = @("IDCP download folder for the kits, filled $(Get-Date -Format 'yyyy-MM-dd HH:mm') from $Root", '')
foreach ($d in Get-ChildItem $Out -Directory | Where-Object { $_.Name -notlike '.work*' }) {
  $files = @(Get-ChildItem $d.FullName -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -ne '.part' })   # .part: a download that is not finished
  $gb = [math]::Round((($files | Measure-Object Length -Sum).Sum) / 1GB, 2)
  $lines += ('{0,-12} {1,8} files {2,8} GB' -f $d.Name, $files.Count, $gb)
}
# the warnings of the parts that were not made in this run (-Only) stay in the list: they are taken from the last CONTENTS.txt
$contents = Join-Path $Out 'CONTENTS.txt'
$kept = @()
if (Test-Path $contents) {
  $made = @($known | Where-Object { ($Only.Count -eq 0) -or ($Only -contains $_) })
  $kept = @(Get-Content $contents | Where-Object { ($_ -match '^  - \[(\w+)\] ') -and ($made -notcontains $Matches[1]) } | ForEach-Object { $_.Substring(4) })
}
$all = @($kept) + @($Problems)
if ($all.Count) { $lines += ''; $lines += 'Not complete:'; $lines += ($all | ForEach-Object { "  - $_" }) }
[IO.File]::WriteAllLines($contents, [string[]]$lines)   # UTF-8 without a byte order mark, so that "cat" on Linux shows it cleanly
$lines | ForEach-Object { Write-Host $_ }
Write-Host "`nThe downloads are in $Out. Next: tools\release\make-release.ps1 and make-devkit.ps1" -ForegroundColor Green
if ($all.Count) { Write-Host "$($all.Count) warning(s): see above and CONTENTS.txt" -ForegroundColor Yellow }
