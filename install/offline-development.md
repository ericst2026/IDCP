# Develop IDCP without internet

This guide sets up a complete IDCP development environment on a machine **without internet access**: the source with its history, IDCP running from that source, the web app's dev server, the tests, and the tools (Git, an editor). Everything comes from the **development kit** `idcp-devkit-<version>.tar` and the image files it names. How it is made: [offline-bundle.md](offline-bundle.md), step 3.

There are three ways to work. Each has one command (step 3).

| | Windows with Docker Desktop | Windows without Docker | Linux with Docker |
|---|---|---|---|
| What runs where | IDCP, MongoDB, MinIO, Ray and the search node in containers; you edit the files on your PC | MongoDB, the search node, the API and the dev server as programs on your PC; no Ray | the same as the first column |
| Good for | everything; this is how IDCP is built and tested | a PC where Docker cannot be installed | a CentOS 8 server or workstation |
| Memory | 16 GB | 8 GB | 16 GB |
| Free disk space | 40 GB | 15 GB | 40 GB |

---

## 1. Unpack the kit

Copy `idcp-devkit-<version>.tar` and `idcp-devkit-<version>.tar.sha256` to the machine: on Windows into `C:\`, on Linux into `/opt`.

**The ways with Docker** also need the images. They are not in the kit: each image is a file of its own, in the folder `images` next to the kit (the release folder). Copy the ten files that the kit's `IMAGES.txt` names, each with its `.sha256` file, into a folder `images` next to the kit: `C:\images` on Windows, `/opt/images` on Linux. For version 1.1.0 they are:

| Files | What they are |
|---|---|
| `idcp-api-1.1.0.tar.gz`, `idcp-ray-1.1.0.tar.gz`, `idcp-search-1.1.0.tar.gz` | IDCP's images with the tag `dev` (`idcp-ray`: the Ray head and the workers) |
| `idcp-web-dev-1.1.0.tar.gz` | the web app's dev server |
| `mongo-7.tar.gz`, `minio-2025.4.22.tar.gz` | MongoDB and MinIO |
| `node-22-bookworm-slim.tar.gz`, `nginx-1.27-alpine.tar.gz`, `ray-2.49.2-py312.tar.gz`, `elasticsearch-8.15.3.tar.gz` | the images IDCP's images are built from (step 7) |

The way without Docker needs no image files.

**Windows** (PowerShell; with your version in place of `1.1.0`):

```powershell
cd C:\
(Get-FileHash idcp-devkit-1.1.0.tar).Hash
Get-Content idcp-devkit-1.1.0.tar.sha256
tar -xf idcp-devkit-1.1.0.tar
```

**Linux:**

```bash
cd /opt
sha256sum -c idcp-devkit-*.tar.sha256          # must say: OK
sudo tar -xf idcp-devkit-*.tar && sudo chown -R $USER: idcp-devkit-*/
```

**Check:** on Windows the first two commands print the same letters and digits. The folder `idcp-devkit-<version>` has `README.md`, `IMAGES.txt`, `source`, `scripts` and `tools`. Its `README.md` lists what is in the kit and, under *Not in this kit*, what was left out when it was made. With Docker: the image files are in `C:\images` (Linux: `/opt/images`), next to the kit folder.

## 2. Install the tools

**Windows.** From the kit folder, double-click each installer and keep its defaults:

| Installer | What for | Needed for |
|---|---|---|
| `tools\windows\Git-<version>-64-bit.exe` | Git, and Git Bash | every way (the scripts take the source out of the kit with it) |
| `tools\windows\VSCodeSetup-x64-<version>.exe` | Visual Studio Code, an editor | optional |
| `installers\windows\wsl.<version>.x64.msi`, then `installers\windows\Docker Desktop Installer.exe` | Docker Desktop | the way with Docker. Follow [windows.md](windows.md), steps A2 and A3: it needs two Windows features and a restart |

**Linux (CentOS 8).** Nothing to do by hand: the script of step 3 installs Docker and git from the kit. The editor is optional: `sudo dnf install --disablerepo='*' tools/linux/code-*.rpm`.

**Check (Windows):** in a **new** PowerShell window, `git --version` prints a version. With Docker: `docker info` prints no error.

## 3. Set up and start: one command

Run the command of your way inside the kit folder.

**Windows with Docker Desktop**

```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev-docker.ps1
```

**Windows without Docker** (start PowerShell **as administrator** the first time: the script then installs Node.js, Python and the Visual C++ runtime itself)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev-windows.ps1
```

**Linux with Docker**

```bash
sudo bash scripts/dev-docker.sh
```

Each script takes the source out of the kit into `C:\idcp\IDCP` (Linux: `/opt/idcp/IDCP`) with `git clone`, loads the images (it checks each image file against its `.sha256` file) or installs the packages, makes the keys, starts everything, and ends with a check: the API answers, sign-in works, one example run ends *succeeded*. Another folder: add `-Install D:\idcp` (Linux: `sudo bash scripts/dev-docker.sh <the kit folder> /srv/idcp`). A script can be run again: what is done is skipped.

**Check:** the last lines say `IDCP runs in development mode` (without Docker: `IDCP is running`) and print the address. Open it and sign in as `admin` / `admin1234`.

## 4. What runs where

With Docker:

| Part | Address | What it is |
|---|---|---|
| the web app | http://localhost:5280 | the dev server (Vite); the page reloads when you save a file in `frontend\src` |
| the API | http://localhost:8080/api/health | restarts by itself after a change in `server\src` |
| Ray | http://localhost:8266 | the Ray dashboard: one head, two workers |
| MongoDB | `mongodb://localhost:27027/idfp` | for `mongosh` or Compass on your PC |
| MinIO | http://localhost:9301 and http://localhost:9311 | the consoles of cold and warm storage |
| the search node | http://localhost:9201 | only reachable from this machine |

Without Docker: the web app at http://localhost:5280, the API at http://localhost:8000, MongoDB on port 27027, the search node on port 9201; each runs in its own window.

## 5. Everyday work

| You changed | With Docker | Without Docker |
|---|---|---|
| a file in `frontend\src\` | nothing: the page reloads | nothing: the page reloads |
| a file in `server\src\` | nothing: the API restarts | nothing: the API restarts |
| a file in `runtime\` | `docker compose restart ray-head ray-worker api` | restart the API (Ctrl+C in its window, then `node --watch src/index.js`) |

The tests:

```powershell
cd C:\idcp\IDCP\server;  npm test
cd C:\idcp\IDCP\runtime; .venv\Scripts\python.exe -m pytest -q        # without Docker
docker compose exec api sh -c "cd /app/server && npm test"            # with Docker
```

Git works as usual; the kit is the place you cloned from. To take in the changes of a **newer kit**:

```powershell
cd C:\idcp\IDCP
git pull C:\idcp-devkit-1.1.0\source\idcp.git.bundle main
```

To carry your own work out, make a bundle of it and bring that file to a machine with internet access: `git bundle create my-work.bundle main`.

**Check:** `git log -1` shows the commit that `source\COMMIT.txt` in the kit names.

## 6. Libraries without internet

Every library the project uses today is in the kit.

```powershell
npm ci --offline --cache C:\idcp-devkit-1.0.0\npm-cache                 # in server\ or frontend\
.venv\Scripts\python.exe -m pip install --no-index --find-links C:\idcp-devkit-1.0.0\wheels\windows -r C:\idcp-devkit-1.0.0\wheels\requirements-base.txt
```

(On Linux: `wheels/linux`.) `--offline` and `--no-index` make npm and pip use only the kit.

A **new** library (a new line in `package.json` or in a `requirements-*.txt`) is not in the kit. Add it on the PC with internet access and make the kits again ([offline-bundle.md](offline-bundle.md), step 7).

## 7. Build the images again

The kit's image files hold the development images and the images they are built from. To put your code into the images without internet access:

```bash
bash tools/release/build-images.sh --from-previous
```

Run it in Git Bash on Windows, in a terminal on Linux, inside the project folder. It copies the code into `idcp-api` and `idcp-web`, and builds the Ray image (`idcp-ray`, for the head and the workers) on top of the one you have, so nothing is downloaded. The Python libraries of the Ray image are listed in `runtime/requirements-ray.txt`; a library that is not installed in the images yet needs internet access.

**Check:** the script ends with the list of the images, each with the tag `dev` and the version.

## 8. Problems

| What you see | What to do |
|---|---|
| the script stops with *Git is not installed* | step 2; then open a **new** PowerShell window |
| the script stops with *Docker is installed but not running* | start Docker Desktop and wait for *Engine running* |
| *port is already allocated* | another program uses one of the ports of step 4: [docker.md](docker.md), *Change a port* |
| `npm ci` says *ENOTCACHED* | that package is not in the kit: the kit was made before `package.json` changed. Make the kits again |
| `pip` says *No matching distribution found* | the same, for a Python package; see *Not in this kit* in the kit's `README.md` |
| compose tries to *pull* an image and fails | the images are not loaded: `powershell -ExecutionPolicy Bypass -File scripts\load-images.ps1` (Linux: `bash scripts/load-images.sh`) |
| the script stops with *the image file ... is missing* | copy that file, with its `.sha256` file, into `images` next to the kit folder (step 1), and run the script again |

More: [windows.md](windows.md), [centos.md](centos.md) and [docker.md](docker.md).
