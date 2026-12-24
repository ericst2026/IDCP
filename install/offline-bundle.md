# The offline kits: everything IDCP needs without internet

A machine without internet cannot download anything, so you first collect everything on a PC **with** internet. The result is two kits, a folder of images and a folder of models:

| File | For | Size |
|---|---|---|
| `idcp-onprem-<version>.tar` | **installing and running** IDCP: Windows, CentOS, Docker, Kubernetes | about 5 to 7 GB, with its image files |
| `idcp-devkit-<version>.tar` | **developing** IDCP: the source with its history, every package, the tools | about 6 to 8 GB, with its image files |
| `images\` | the images, **one file per image**: `<name>-<tag>.tar.gz`, for example `idcp-api-1.1.0.tar.gz` | |
| `models\` | the models of the GPU operators, one folder each: `all-MiniLM-L6-v2`, `fineweb-edu-classifier`, `topic-classifier-nourl` | |

The images are **not inside the kits**. Each kit has a file `IMAGES.txt` that names the image files it needs. One image file serves both kits: an IDCP image's file holds the image with two tags, the version and `dev`.

The models are not inside the kits or the images either. After the install, each model folder is uploaded to IDCP storage (**Storage → cold → models → Upload a folder**, giving `cold:/models/<name>/...`); each Ray machine copies a model once the first time a step needs it ([ray-cluster.md](ray-cluster.md), step 9.5). Large language models such as Qwen3-8B are not in the release: a site uploads its own copy into storage.

The release has **two Ray images**: `idcp-ray-<version>.tar.gz` (1.2 GB; no PyTorch or CUDA) for every flow without a GPU, and `idcp-ray-gpu-ocrfix-1.3.1.tar.gz` (11.6 GB) for GPU machines and all GPU flows. Each is one image for the head and the workers. The GPU image is made in the ocrfix project and put into `images\` next to the other image files.

Each file has a small file next to it, `<name>.sha256`, to check that the copy is intact. You carry the kit and the image files it needs to the other machines (USB drive, network share) and follow the guide of that machine.

**Time needed:** 1 to 3 hours on a normal connection, almost all of it waiting for downloads.

---

## 1. What the PC with internet needs

| Needed | Why | Check |
|---|---|---|
| Windows 10 or 11 (64-bit) | the download script is a PowerShell script | |
| Docker Desktop, running | builds and saves the images; makes the Linux packages | `docker --version` |
| Git for Windows | its Git Bash runs the scripts that make the kits | `git --version` |
| Node.js 20 or newer | collects the npm packages for Windows | `node --version` |
| Python 3.12 | collects the Python packages for Windows | `python --version` (or the project has `runtime\.venv`) |
| 60 GB free disk space | the downloads, the two kits, and Docker's own copies of the images | |

Docker Desktop and Node.js: see [windows.md](windows.md), part A, steps 2 and 3 (on this PC you can download them the normal way).

## 2. Download, build, make the release kit

Open **PowerShell**, go to the project folder and run:

```powershell
cd D:\ttm\IDCP
powershell -ExecutionPolicy Bypass -File tools\release\make-release.ps1 -Fetch -Build
```

It does three things, and prints a line for each step:

1. **Download** (`-Fetch`): the installers, programs and packages go into the download folder next to the project, `D:\ttm\idcp-offline`. This is the script `tools\offline\pack.ps1`.
2. **Build** (`-Build`): IDCP's images are built from the source. This is `tools/release/build-images.sh`.
3. **Make the kit**: the project, the scripts, the guides and the downloads are put together as `D:\ttm\idcp-release\idcp-onprem-<version>.tar`. The images are saved next to it, one file each, in `D:\ttm\idcp-release\images` (a file that is there already is kept; `-Images` saves it again). The models of the download folder are copied next to it too, one folder each, in `D:\ttm\idcp-release\models` (not into the kit). The GPU Ray image is not made here: its file `idcp-ray-gpu-ocrfix-1.3.1.tar.gz` (with its `.sha256` file) comes from the ocrfix project and is put into `D:\ttm\idcp-release\images` by hand. (`tools/release/build-images.sh --gpu` builds IDCP's GPU image `idcp-ray-gpu`, which is not shipped: it is only the base the ocrfix project builds its GPU image on.)

The version is the text in the file `VERSION` in the project folder (for example `1.1.0`). Change it there before you make the kits of a new version.

**If it stops** (network error, Docker not running): fix the cause and run the same command again. A file that is already downloaded is not downloaded again, and a download that broke off goes on where it stopped.

**A slow connection.** The kit is made even when a download is missing: what is missing is listed at the end, and in the kit's `README.md` under *Not in this kit*. Run the command again later (without `-Build`) to add the rest.

**Check:** the last lines name the two files, `idcp-onprem-<version>.tar` and `idcp-onprem-<version>.tar.sha256`, and there is no line `the kit is NOT complete`. `D:\ttm\idcp-release\images` holds `idcp-api-<version>.tar.gz`, `idcp-web-<version>.tar.gz`, `idcp-ray-<version>.tar.gz`, `idcp-search-<version>.tar.gz`, `mongo-7.tar.gz` and `minio-2025.4.22.tar.gz`, each with its `.sha256` file. `D:\ttm\idcp-release\models` holds the model folders (if a line says there are no models, run `tools\offline\pack.ps1 -Only Models`, then the command again: they are only needed for GPU operators).

## 3. Make the development kit

```powershell
git status            # commit your changes first: the kit's source is what git has
powershell -ExecutionPolicy Bypass -File tools\release\make-devkit.ps1
```

It uses the images and the download folder of step 2, and writes `D:\ttm\idcp-release\idcp-devkit-<version>.tar`. Its image files go into the same `D:\ttm\idcp-release\images`: the IDCP files of step 2 serve it as they are, and it adds `idcp-web-dev-<version>.tar.gz` (the web app's dev server) and the images IDCP's images are built from: `node-22-bookworm-slim.tar.gz`, `nginx-1.27-alpine.tar.gz`, `ray-2.49.2-py312.tar.gz` and `elasticsearch-8.15.3.tar.gz`.

**Check:** the last lines name `idcp-devkit-<version>.tar`. If the script says that files *are not committed*, commit them and run it again: a change that is not committed is not in the kit's source.

## 4. What is in the kits

The release kit, unpacked:

| Folder | What it holds | Used by |
|---|---|---|
| `IMAGES.txt` | the image files the kit needs, one line per file (`<file> <image>`): `idcp-api`, `idcp-web`, `idcp-ray` (the Ray head and the workers), `idcp-search` (tag: the version), `mongo:7`, `bitnamilegacy/minio`. The files themselves are in `images\` next to the kit | Docker, Kubernetes |
| `compose\`, `k8s\`, `systemd\` | the files for Docker Compose, Kubernetes and systemd | each install |
| `app\` | the IDCP source of this version (without your data, your keys and `runtime\tests\cloud.env`) | installs without Docker; the scripts copy it to the install folder |
| `installers\windows\` | Docker Desktop, WSL; Node.js, Python, the Visual C++ runtime, MongoDB, mongosh, Elasticsearch and its ICU plugin | Windows |
| `installers\linux\el8\rpms\` | Docker 26.1 with Compose, nginx, git and what they depend on, as a package repository `dnf` can use offline | CentOS |
| `installers\linux\` | Node.js, Python 3.12 (a ready-made folder), MongoDB, mongosh, Elasticsearch, the ICU plugin, MinIO (`minio`, `mc`) | CentOS without Docker |
| `installers\k3s\` | k3s (a small Kubernetes): its program, its images, its install script, its SELinux package | Kubernetes |
| `npm-cache\`, `wheels\` | the npm packages and the Python packages (Python 3.12, Windows and CentOS 8) | installs without Docker |
| `scripts\` | the one-command install scripts, `load-images`, `make-secrets` | every guide |
| `docs\` | these guides | you |
| `README.md`, `INSTALL.md`, `SHA256SUMS` | what is in the kit and what is missing; the install in short; the checksum of every file | you |

The development kit has the same `npm-cache`, `wheels`, `installers`, `scripts` and `docs`, and in place of the rest:

| Folder | What it holds |
|---|---|
| `source\idcp.git.bundle` | the repository with its full history: `git clone source/idcp.git.bundle` |
| `IMAGES.txt` | the image files the kit needs: the development images (tag `dev`: `idcp-api`, `idcp-ray`, `idcp-search`, and the web app's dev server `idcp-web-dev`), `mongo:7`, `bitnamilegacy/minio`, and the images they are built from (`node:22-bookworm-slim`, `nginx:1.27-alpine`, `rayproject/ray:2.49.2-py312`, `elasticsearch:8.15.3`). The files themselves are in `images\` next to the kit |
| `node\`, `python\` | Node.js 22 and Python 3.12 for Windows and Linux |
| `tools\` | Git for Windows, Visual Studio Code (Windows installer, RPM for CentOS 8) |

## 5. Options

The download step by itself, with its options:

```powershell
powershell -ExecutionPolicy Bypass -File tools\offline\pack.ps1 -Only Python,Linux
```

| You want | Add to `pack.ps1` |
|---|---|
| only some parts (after a failed part) | `-Only Npm,Python` (parts: `Npm`, `Python`, `Windows`, `Linux`, `K8s`, `Tools`, `Models`) |
| the test databases too (PostgreSQL, Kafka and the others that `docker compose --profile connectors` starts): about 15 GB more, into `images\idcp-test-systems.tar` of the download folder | `-WithTestSystems` |
| packages for CentOS Stream 9 / RHEL 9 in place of CentOS 8 | `-LinuxImage quay.io/centos/centos:stream9 -MongoLinux rhel90 -El el9` |
| another version of a program | `-NodeLine latest-v22.x`, `-PythonVersion 3.12.10`, `-MongoVersion 7.0.14`, `-ElasticVersion 8.15.3`, `-K3sVersion v1.31.4+k3s1` |

**The Linux packages are made for CentOS 8** (CentOS Linux 8, CentOS Stream 8, and the systems built like it: RHEL 8, Rocky Linux 8, AlmaLinux 8). CentOS 8's own package servers are closed, so the RPM packages come from AlmaLinux 8, which is made to match it, and Docker's packages from Docker's own CentOS 8 repository (the last version there is Docker 26.1).

The other scripts in `tools\release` (run them in Git Bash, or on Linux):

| Script | What it does |
|---|---|
| `build-images.sh` | builds IDCP's images; `--from-previous` builds on top of the images on this PC, without downloading the libraries again (for a slow connection, or when only code changed); `--gpu` builds only IDCP's GPU image `idcp-ray-gpu`, the base the ocrfix project builds the shipped GPU image `idcp-ray-gpu-ocrfix` on |
| `package-images.sh onprem\|devkit\|gpu <folder>` | saves a kit's images into `<folder>`, one `<name>-<tag>.tar.gz` per image with its `.sha256` file (`gpu`: IDCP's GPU image `idcp-ray-gpu`, which is not shipped: it is only the base of the ocrfix project's GPU image; developers use it for that) |
| `make-release.sh`, `make-devkit.sh` | make the kits (what `make-release.ps1` and `make-devkit.ps1` start) |
| `load-images.sh`, `load-images.ps1` | load a kit's images on the other machine: into Docker, into k3s (`--containerd`), or pushed to a registry. They read `IMAGES.txt`, look for the files in `images` next to the kit folder and in `images` inside it, and check each `.sha256` file |
| `make-secrets.sh`, `make-secrets.ps1` | make the three keys of an installation |

## 6. Carry the kits

Copy the `.tar` file and its `.sha256` file to a USB drive or a network share. Copy the image files the kit needs too, each with its `.sha256` file, into a folder `images` next to it: the files its `IMAGES.txt` names. For the release kit these are `idcp-api-<version>.tar.gz`, `idcp-web-<version>.tar.gz`, `idcp-ray-<version>.tar.gz`, `idcp-search-<version>.tar.gz`, `mongo-7.tar.gz` and `minio-2025.4.22.tar.gz`; for GPU machines of a Ray cluster also `idcp-ray-gpu-ocrfix-1.3.1.tar.gz` (11.6 GB) ([ray-cluster.md](ray-cluster.md)). An install without Docker needs no image files. For GPU flows, copy the folder `models` too (next to the kit, like `images`): its model folders are uploaded to IDCP storage after the install.

- On the other machine, put the folder `images` next to the unpacked kit folder (for example `/opt/images` next to `/opt/idcp-kit`, or `C:\images` next to `C:\idcp-kit`), or into the kit folder. The install scripts and `load-images` look in both places and check each file against its `.sha256` file; the install scripts load only the images that Docker does not have yet.
- A USB drive must be formatted as **exFAT or NTFS**: the files are larger than 4 GB, which FAT32 cannot hold.
- On the other machine, check and unpack the file as the guide of that machine says (the first step of [windows.md](windows.md), [centos.md](centos.md) or [offline-development.md](offline-development.md)).

**Check (on the other machine):** `sha256sum -c idcp-onprem-<version>.tar.sha256` says `OK` (on Windows: `(Get-FileHash idcp-onprem-<version>.tar).Hash` prints the same letters and digits as the `.sha256` file holds).

## 7. When IDCP changes later

| What changed | Do |
|---|---|
| only code (`server\`, `runtime\`, `frontend\src\`) | set the new version in `VERSION`, then `make-release.ps1 -Build` and `make-devkit.ps1`. (Or, on the machine without internet, put the code into its images there: [docker.md](docker.md), *Update the code without internet*.) |
| a library (`package.json`, `requirements-*.txt`) | `make-release.ps1 -Fetch -Build`, then `make-devkit.ps1` |
| a Python library of the Ray image | edit `runtime\requirements-ray.txt`, then as the line above |

On the other machine, **with Docker**: unpack the new kit, copy the new image files into `images` next to it, and run the same install script again from the new kit folder. It loads the new images, sets the new version and starts IDCP again; data and keys stay.

An install **without Docker** is not updated this way: its script leaves a project folder that exists as it is, so the new code is not put in place. There is no tested update step for it yet.

## 8. Next

Go to the guide of the machine you install on: [windows.md](windows.md), [centos.md](centos.md) or [kubernetes.md](kubernetes.md). For developing: [offline-development.md](offline-development.md).
