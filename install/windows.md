# IDCP on Windows

Two ways, each complete on its own:

| | Part A: with Docker Desktop | Part B: without Docker |
|---|---|---|
| Good for | developing **and** running IDCP; this is how IDCP is built and tested | developing and trying IDCP on a PC where Docker cannot be installed |
| Where runs do their work | Ray, in containers (2 workers) | inside the API's own process, one run at a time on this PC |
| Storage | MinIO, in containers | plain folders |
| Needs | 16 GB memory, virtualization on | 8 GB memory |

Both work **without internet** with the release kit, the file `idcp-onprem-<version>.tar` ([offline-bundle.md](offline-bundle.md)). The steps below install from the kit, unpacked as `C:\idcp-kit`. With internet, you can download the same installers yourself; each step says what to get.

**Unpack the kit first.** Copy `idcp-onprem-<version>.tar` and `idcp-onprem-<version>.tar.sha256` to `C:\`, open **PowerShell**, and run (with your version in place of `1.1.0`):

```powershell
cd C:\
(Get-FileHash idcp-onprem-1.1.0.tar).Hash
Get-Content idcp-onprem-1.1.0.tar.sha256
tar -xf idcp-onprem-1.1.0.tar
Rename-Item idcp-onprem-1.1.0 idcp-kit
```

**Check:** the first two commands print the same letters and digits (capital or small letters do not matter), and `dir C:\idcp-kit` shows `README.md`, `IMAGES.txt`, `installers` and `scripts`.

**For part A, copy the images too.** They are not in the kit: each image is a file of its own, in the folder `images` next to the kit (the release folder). Part A needs the six files that `C:\idcp-kit\IMAGES.txt` names, each with its `.sha256` file: `idcp-api-1.1.0.tar.gz`, `idcp-web-1.1.0.tar.gz`, `idcp-ray-1.1.0.tar.gz`, `idcp-search-1.1.0.tar.gz`, `mongo-7.tar.gz` and `minio-2025.4.22.tar.gz`. Put them in the folder `C:\images`, next to `C:\idcp-kit`.

**Check:** `dir C:\images` lists the six `.tar.gz` files and their six `.sha256` files. Part B needs no images.

---

# Quick way: one command

Each part of this guide has a script that does its steps. They are PowerShell scripts: Windows cannot run `.sh` files by itself. With the kit unpacked as `C:\idcp-kit`, open **PowerShell** and run **one** of these:

| You want | Command |
|---|---|
| part A: IDCP in Docker Desktop (production: the web app at http://localhost) | `powershell -ExecutionPolicy Bypass -File C:\idcp-kit\scripts\install-windows-docker.ps1` |
| a development environment in Docker Desktop: the code in `C:\idcp\IDCP`, the web app's dev server at http://localhost:5280 | `powershell -ExecutionPolicy Bypass -File <the development kit>\scripts\dev-docker.ps1` (needs the **development kit**, `idcp-devkit-<version>.tar`: [offline-development.md](offline-development.md)) |
| part B: IDCP without Docker | `powershell -ExecutionPolicy Bypass -File C:\idcp-kit\scripts\install-windows-native.ps1` |
| a development environment without Docker (the API restarts after each change of its code) | `powershell -ExecutionPolicy Bypass -File <the development kit>\scripts\dev-windows.ps1` (the development kit again) |

Each script prints the step it is at, stops at the first error with a message that says what to do, and ends with this guide's checks (the API answers, sign-in works, one example run ends *succeeded*) and the address to open. It makes the keys itself and never shows them. You can run it again: a step that is already done is skipped, and keys that exist are kept.

Two things a script cannot do for you:

- **Docker Desktop and WSL** (steps A2 and A3) need a restart of the computer and your answers in their installers. Do these two steps by hand first. If you forget, the script stops and lists them.
- **Node.js, Python and the Visual C++ runtime** (step B1) are installed by the script only when PowerShell was started **as administrator**. Otherwise it stops and names the installer to double-click.

The scripts use the kit they are in. IDCP in another folder than `C:\idcp`: add `-Install D:\idcp` (and `-Kit E:\idcp-onprem-1.1.0` to name another kit folder). Without Docker, a port that is taken can be changed too: `-ApiPort 8001 -MongoPort 27028 -SearchPort 9202 -WebPort 5281`.

The rest of this guide is the same work by hand, step by step. Use it to see what the script did, or when a step fails.

---

# Part A: Windows with Docker Desktop

**What you will have at the end:** IDCP in containers, and the web app at http://localhost:5280 (development) or http://localhost (production).

**Time needed:** about 45 minutes.

## A1. Check the computer

| | Minimum | Recommended |
|---|---|---|
| Windows | Windows 10 version 22H2, or Windows 11 (64-bit) | |
| Memory | 16 GB | 32 GB |
| Free disk space | 40 GB | 60 GB |
| CPU | 4 cores | 8 cores or more |

**Virtualization must be on.** Open **Task Manager → Performance → CPU**: it should say *Virtualization: Enabled*. If not, turn it on in the computer's BIOS setup (the option is called *Intel VT-x*, *AMD-V* or *SVM*).

## A2. Install WSL (Docker needs it)

1. Open **PowerShell as administrator** (Start → type `powershell` → right-click → *Run as administrator*) and turn on two Windows features. They are part of Windows, so no internet is needed:

   ```powershell
   dism.exe /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
   dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
   ```

2. **Restart the computer.**
3. Double-click `C:\idcp-kit\installers\windows\wsl.<version>.x64.msi` and finish the installer. (With internet: `wsl --install --no-distribution` does the same.)

**Check** (in a new PowerShell window):

```powershell
wsl --version
```

It prints a *WSL version* line. You do not need to install a Linux distribution.

## A3. Install Docker Desktop

1. Double-click `C:\idcp-kit\installers\windows\Docker Desktop Installer.exe`. Keep **Use WSL 2 instead of Hyper-V** ticked. Restart or sign out when the installer asks.
2. Start **Docker Desktop**. Accept the terms. You can skip signing in (*Continue without signing in*).
3. Wait until it says **Engine running** (bottom left).

**Check:**

```powershell
docker --version
docker compose version
```

Both print a version number. *Cannot connect to the Docker daemon* means Docker Desktop is not running yet.

## A4. Copy the project

Copy the folder `C:\idcp-kit\app` to `C:\idcp\IDCP`:

```powershell
New-Item -ItemType Directory -Force C:\idcp | Out-Null
robocopy C:\idcp-kit\app C:\idcp\IDCP /E /NFL /NDL /NJH
cd C:\idcp\IDCP
```

All following commands are run **inside `C:\idcp\IDCP`**.

**Check:** `dir` shows `docker-compose.yml`, `docker-compose.prod.yml` and the folders `server`, `frontend`, `runtime`, `docker`.

## A5. Load the images

The image files are in `C:\images` (*Unpack the kit first*, above). Load them all:

```powershell
powershell -ExecutionPolicy Bypass -File C:\idcp-kit\scripts\load-images.ps1
```

It reads `C:\idcp-kit\IMAGES.txt`, finds each file in `C:\images` (or in `C:\idcp-kit\images`), checks it against its `.sha256` file and loads it. This takes 5 to 15 minutes and prints one `Loaded image: ...` line per image. A missing file stops it with its name: copy that file and run it again. (By hand, one file at a time: `docker load -i C:\images\idcp-api-1.1.0.tar.gz`.)

**Check:**

```powershell
docker image ls
```

The list has `idcp-api`, `idcp-ray`, `idcp-search` and `idcp-web` (their TAG is the kit's version, for example `1.1.0`, and `dev`), `mongo` and `bitnamilegacy/minio`. `idcp-ray` is one image for the Ray head and the Ray workers.

(With internet, and no kit: `docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile ui build` builds them instead: 15 to 40 minutes.)

## A6. Make sure the ports are free

| Port | Used by |
|---|---|
| 5280 | the web app (development) |
| 80 | the web app (production) |
| 8080 | the API |
| 8266 | the Ray dashboard |
| 27027 | MongoDB |
| 9300, 9301 | MinIO cold (storage, console) |
| 9310, 9311 | MinIO warm (storage, console) |
| 9201 | the search node (only reachable from this computer) |

```powershell
netstat -ano | findstr ":5280 :8080 :8266 :27027 :9300 :9301 :9310 :9311 :9201"
```

No output means all are free. If a port is taken, see [docker.md](docker.md), *Change a port*.

## A7. Set the keys

IDCP needs three secret values in the file `.env` in the project folder. Make new ones for each installation. This prints three lines; copy them:

```powershell
foreach ($k in 'IDFP_SECRET_KEY', 'IDFP_JWT_SECRET', 'IDFP_WORKER_TOKEN') {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  "$k=" + [Convert]::ToBase64String($b)
}
```

Open `.env` in Notepad (`notepad .env`; answer **Yes** when it asks to create the file), put the three lines in it, add one more line with the kit's version (the text in `C:\idcp-kit\VERSION`), and save:

```
IDCP_VERSION=1.1.0
```

(`powershell -ExecutionPolicy Bypass -File C:\idcp-kit\scripts\make-secrets.ps1` writes the three keys into `.env` for you; the `IDCP_VERSION` line you still add yourself.)

| Key | What it is for |
|---|---|
| `IDCP_VERSION` | which images to run: the ones the kit brought, for example `idcp-api:1.1.0`. Without this line Docker runs the images with the tag `dev`: the image files carry that tag too, for the same images |
| `IDFP_SECRET_KEY` | the master key that encrypts passwords stored in IDCP. **Keep a copy somewhere safe, apart from backups:** without it, stored passwords cannot be read |
| `IDFP_JWT_SECRET` | signs the sign-in tokens |
| `IDFP_WORKER_TOKEN` | lets the Ray workers talk to the API |

## A8. Start IDCP

Choose one of the two ways.

### Development: the code is read from your folders

Development needs the **development kit** (`idcp-devkit-<version>.tar`): it has the development images (tag `dev`, with the web app's dev server) and the source with its history. One command sets it up: [offline-development.md](offline-development.md). By hand, after loading that kit's images and with **no** `IDCP_VERSION` line in `.env`:

```powershell
docker compose up -d --no-build --scale ray-worker=2
```

The API and Ray read `server\` and `runtime\` from the project folder, so a change in the code is used after a restart of that part (step A11).

Then start the web app. Pick one:

- **In a container** (nothing else to install):

  ```powershell
  docker compose --profile ui up -d --no-build web-dev
  ```

- **With Node.js on Windows** (faster page reloads). Install `C:\idcp-kit\installers\windows\node-v<version>-x64.msi` with the default options, open a **new** PowerShell window, then:

  ```powershell
  cd C:\idcp\IDCP\frontend
  npm run dev
  ```

  Leave that window open. The first time, install the web app's libraries before `npm run dev`: `npm ci --offline --cache C:\idcp-kit\npm-cache` (`--offline` makes npm use only the kit).

The web app is at **http://localhost:5280**.

### Production: everything inside the containers

```powershell
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=2
```

The code is the one inside the images, and the web app runs in a container too. The web app is at **http://localhost** (port 80). Another port: add a line `IDFP_WEB_PORT=8088` to `.env`.

For other computers to reach it, allow the port in Windows Firewall (PowerShell as administrator):

```powershell
New-NetFirewallRule -DisplayName "IDCP web" -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow
```

They then open `http://<this computer's name>`.

## A9. Wait for the seed

The first start runs the **seed**, which installs the storage backends, the demo data, all operators and flows, and the accounts (1 to 3 minutes):

```powershell
docker compose logs -f seed
```

Wait until the last line is **`seed complete`**, then press **Ctrl+C** (this only stops watching the log).

**Check:**

```powershell
docker compose ps
```

`idcp-api`, `idcp-mongo`, `idcp-minio-cold`, `idcp-minio-warm`, `idcp-ray-head`, `idcp-ray-worker-1`, `idcp-ray-worker-2` and `idcp-search` are **running** (`idcp-seed` has finished). And http://localhost:8080/api/health shows `"status":"ok","db":"connected"`.

## A10. Sign in and check

1. Open the web app (http://localhost:5280 or http://localhost).
2. Sign in with User ID **`admin`** and password **`admin1234`**, then change the password: the round initial at the top right → **Account → Password**.
3. Check that the platform works:
   1. **Dashboard → Ray workers**: *reachable*, **2 workers**.
   2. **Storage**: cold, warm and hot are **up**.
   3. **Flows → example-db-to-db → Run → Run**: after a few seconds the run page shows **succeeded**.
   4. **Flows → pdf-ocr → Run → Run**: ends **succeeded** after about a minute.
   5. **Search → Contents**, type `firmware`: results from the example dataset `cold/tables/tickets-orc` (ORC files); `titanium` finds rows of `cold/tables/products-parquet` (Parquet files). Their first indexing runs a minute or two after the first start.

If all five work, the installation is complete.

## A11. Develop

| You changed | Do this |
|---|---|
| a file in `frontend\src\` | nothing: the page reloads by itself |
| a file in `server\src\` | `docker compose restart api` |
| a file in `runtime\` | `docker compose restart ray-head ray-worker` (and `api`, if it is code the API's helper uses) |
| a library (`package.json`, `requirements-*.txt`) | needs internet: build the images again on the PC with internet and make the kit again |

To run the **server tests** you need Node.js (step A8) and IDCP running:

```powershell
cd C:\idcp\IDCP\server
npm test
```

To run the **runtime tests** you need Python on Windows: do steps B1 and B4 of part B, then:

```powershell
cd C:\idcp\IDCP\runtime
.venv\Scripts\python.exe -m pytest -q
```

## A12. Everyday use

| You want to | Command (in `C:\idcp\IDCP`) |
|---|---|
| start IDCP after a restart of the computer | start Docker Desktop, then the command of step A8 |
| stop IDCP (keeps all data) | `docker compose stop` |
| see what is running | `docker compose ps` |
| see the server's log | `docker compose logs -f api` |
| more or fewer workers | the command of step A8 with `--scale ray-worker=3` |

More commands, moving data from another machine, and problems: [docker.md](docker.md).

---

# Part B: Windows without Docker

Here every part runs as a normal Windows program. It is meant for **developing and trying IDCP**, not for a server that many people use:

- runs do their work inside the API's process, not on a Ray cluster, so **Dashboard → Ray workers** shows *not reachable* (that is expected);
- cold and warm storage are folders, not MinIO;
- a few text operators need libraries that exist only for Linux. The file `C:\idcp-kit\README.md` lists the Python packages that have no Windows version.

**What you will have at the end:** the web app at http://localhost:5280, with MongoDB, the search node, the API and the web app each in its own window.

**Time needed:** about 30 minutes.

## B1. Install the programs

Run these installers from `C:\idcp-kit\installers\windows\`, each with its default options:

| Installer | Note |
|---|---|
| `vc_redist.x64.exe` | the Visual C++ runtime that MongoDB and some Python packages need |
| `node-v<version>-x64.msi` | Node.js |
| `python-3.12.<n>-amd64.exe` | tick **Add python.exe to PATH** on the first screen |

**Check** (in a **new** PowerShell window):

```powershell
node --version      # v22.x
python --version    # Python 3.12.x
```

## B2. Unpack MongoDB and the search node

```powershell
$b = 'C:\idcp-kit\installers\windows'
New-Item -ItemType Directory -Force C:\idcp\programs, C:\idcp\data\mongo, C:\idcp\data\cold, C:\idcp\data\warm, C:\idcp\data\hot, C:\idcp\data\search | Out-Null
Expand-Archive (Get-Item "$b\mongodb-windows-*.zip") C:\idcp\programs
Expand-Archive (Get-Item "$b\elasticsearch-*-windows-x86_64.zip") C:\idcp\programs
Rename-Item (Get-Item C:\idcp\programs\mongodb-win32-*) mongodb
Rename-Item (Get-Item C:\idcp\programs\elasticsearch-*) elasticsearch
```

**Check:** `C:\idcp\programs\mongodb\bin\mongod.exe` and `C:\idcp\programs\elasticsearch\bin\elasticsearch.bat` exist.

(`mongosh-*.zip` in the kit is MongoDB's command line. IDCP does not need it; unpack it the same way if you want to look into the database yourself.)

## B3. Set up the search node

Install the ICU plugin (it splits text into words for every script) and write the settings:

```powershell
$es = 'C:\idcp\programs\elasticsearch'
& "$es\bin\elasticsearch-plugin.bat" install --batch ("file:///" + (Get-Item C:\idcp-kit\installers\windows\analysis-icu-*.zip).FullName.Replace('\', '/'))

Add-Content "$es\config\elasticsearch.yml" @'

# IDCP
discovery.type: single-node
xpack.security.enabled: false
xpack.ml.enabled: false
network.host: 127.0.0.1
http.port: 9201
path.data: C:/idcp/data/search
'@
Set-Content -Encoding ascii "$es\config\jvm.options.d\heap.options" "-Xms1g", "-Xmx1g"
```

**Check:** the plugin command ends with `Installed analysis-icu`.

Without the search node IDCP still works: the Search page then runs on MongoDB, and content search is off. To leave it out, skip this step and start IDCP with `-NoSearch` (step B7).

## B4. Install the Python packages

```powershell
cd C:\idcp\IDCP        # copy the project first: step A4
python -m venv runtime\.venv
$py = 'runtime\.venv\Scripts\python.exe'
$from = 'C:\idcp-kit\wheels\windows'
& $py -m pip install --no-index --find-links $from -r C:\idcp-kit\wheels\requirements-base.txt
```

`--no-index` tells pip to use only the kit and never the internet.

Then the optional packages (more data sources and the text operators). One that has no Windows version is skipped:

```powershell
Get-Content C:\idcp-kit\wheels\requirements-optional.txt | ForEach-Object {
  & $py -m pip install --no-index --find-links $from $_
  if ($LASTEXITCODE -ne 0) { Write-Host "skipped: $_" -ForegroundColor Yellow }
}
```

**Check:**

```powershell
runtime\.venv\Scripts\python.exe -c "import fsspec, pymongo, yaml, pypdf; print('ok')"
```

## B5. Install the npm packages

The libraries of the server and of the web app come from the kit. `--offline` makes npm use only the kit:

```powershell
cd C:\idcp\IDCP\server;   npm ci --offline --cache C:\idcp-kit\npm-cache
cd C:\idcp\IDCP\frontend; npm ci --offline --cache C:\idcp-kit\npm-cache
```

**Check:** both end with `added ... packages`, and the folders `server\node_modules` and `frontend\node_modules` exist.

## B6. Write the settings

Create the file `C:\idcp\IDCP\server\.env` (`notepad C:\idcp\IDCP\server\.env`) with this content. Replace the first three values with keys of your own (step A7 prints them):

```ini
IDFP_SECRET_KEY=<your key>
IDFP_JWT_SECRET=<your key>
IDFP_WORKER_TOKEN=<your key>

PORT=8000
IDFP_MONGO_URI=mongodb://127.0.0.1:27027/idfp
IDFP_DRIVER_LAUNCHER=subprocess
IDFP_API_URL_FOR_WORKERS=http://127.0.0.1:8000
IDFP_SEARCH_URL=http://127.0.0.1:9201
IDFP_TIMEZONE=UTC

# used once, by the seed: where the storage folders and the demo database are
IDFP_SEED_COLD_PATH=C:/idcp/data/cold
IDFP_SEED_WARM_PATH=C:/idcp/data/warm
IDFP_SEED_HOT_PATH=C:/idcp/data/hot
IDFP_SEED_DEMO_MONGO=mongodb://127.0.0.1:27027
```

| Line | Meaning |
|---|---|
| `IDFP_DRIVER_LAUNCHER=subprocess` | runs do their work next to the API, without Ray |
| `IDFP_SEARCH_URL` | the search node. Leave the value empty if you skipped step B3 |
| `IDFP_SEED_COLD_PATH`, `IDFP_SEED_WARM_PATH` | make cold and warm storage plain folders |
| `IDFP_TIMEZONE` | schedules run at this UTC offset: `UTC`, or for example `+09:00` |

This file is read only when IDCP runs directly on Windows. Docker does not use it.

## B7. Start IDCP

```powershell
cd C:\idcp\IDCP
powershell -ExecutionPolicy Bypass -File tools\native\start-windows.ps1
```

Four windows open: **IDCP MongoDB**, **IDCP search**, **IDCP API** and **IDCP web app**. The script waits for each and ends with `IDCP is running: http://localhost:5280`. (Other folder than `C:\idcp`: add `-Base D:\idcp`. Without the search node: add `-NoSearch`.)

If Windows Firewall asks whether to allow MongoDB, Java or Node.js, choose **Cancel**: they are only used from this computer.

**The first time only**, run the seed in another PowerShell window. It installs the storage backends, the demo data, the operators, the flows and the accounts:

```powershell
cd C:\idcp\IDCP\server
node src/scripts/seed.js
```

**Check:** the last line is `seed complete`, and http://localhost:8000/api/health shows `"status":"ok","db":"connected"`.

## B8. Sign in and check

1. Open **http://localhost:5280** and sign in with **`admin`** / **`admin1234`**. Change the password: the round initial at the top right → **Account → Password**.
2. **Storage**: cold, warm and hot are **up**, each a folder under `C:\idcp\data`.
3. **Flows → example-db-to-db → Run → Run**: ends **succeeded**.
4. **Flows → pdf-ocr → Run → Run**: ends **succeeded**.
5. **Search → Contents**, type `firmware`: results from the example dataset `cold/tables/tickets-orc` (ORC files); `titanium` finds rows of `cold/tables/products-parquet` (Parquet files). Their first indexing runs a minute or two after the first start. (Needs the search node: not with `-NoSearch`.)

## B9. Develop and everyday use

| You want to | Do this |
|---|---|
| start IDCP | the command of step B7 (it skips what is already running) |
| stop IDCP | close the four windows (or press Ctrl+C in each). The data stays in `C:\idcp\data` |
| use a change in `frontend\src\` | nothing: the page reloads by itself |
| use a change in `server\src\` | in the **IDCP API** window: Ctrl+C, then `node src/index.js`. Or start it with `node --watch src/index.js`, which restarts on every change |
| use a change in `runtime\` | restart the API the same way (its helper reads the runtime) |
| run the server tests | `cd server; npm test` |
| run the runtime tests | `cd runtime; .venv\Scripts\python.exe -m pytest -q` |
| start completely fresh (**deletes all IDCP data**) | stop IDCP, delete the folders inside `C:\idcp\data`, then step B7 with the seed |

## B10. Problems

| Problem | What to do |
|---|---|
| `start-windows.ps1` says *missing: ...* | that step was not done: B2 (programs), B4 (Python), B6 (`server\.env`) |
| the **IDCP MongoDB** window closes at once | the Visual C++ runtime is missing (step B1), or port 27027 is taken: `netstat -ano \| findstr :27027` |
| the **IDCP search** window stops with *not enough memory* | lower the two values in `config\jvm.options.d\heap.options` to `512m`, or start with `-NoSearch` |
| the seed keeps printing *waiting for services* | MongoDB is not running: look at its window |
| a run fails with *No module named ...* | that Python package was skipped in step B4: the operator needs Linux. Use part A for it |
| `npm` or `python` is *not recognized* | close and reopen PowerShell after installing (step B1) |
