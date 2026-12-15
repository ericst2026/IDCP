# The offline bundle: everything IDCP needs without internet

A machine without internet cannot download anything, so you first collect everything on a PC **with** internet. The result is one folder, the **offline bundle**. You copy it to the other machines (USB drive, network share) and follow the guide of that machine.

**What you will have at the end:** the folder `idcp-offline` (about 15 to 20 GB), holding the project, the container images, the npm packages, the Python packages, and the installers for Windows, CentOS and Kubernetes.

**Time needed:** 1 to 3 hours, almost all of it waiting for downloads.

---

## 1. What the PC with internet needs

| Needed | Why | Check |
|---|---|---|
| Windows 10 or 11 (64-bit) | the script is a PowerShell script | |
| Docker Desktop, running | builds and saves the images; makes the Linux packages | `docker --version` |
| Node.js 20 or newer | collects the npm packages for Windows | `node --version` |
| Python 3.12 | collects the Python packages for Windows | `python --version` (or the project has `runtime\.venv`) |
| 40 GB free disk space | the bundle, plus Docker's own copies of the images | |

Docker Desktop and Node.js: see [windows.md](windows.md), part A, steps 2 and 3 (on this PC you can download them the normal way).

## 2. Make the bundle

Open **PowerShell**, go to the project folder and run the script:

```powershell
cd D:\ttm\IDCP
powershell -ExecutionPolicy Bypass -File tools\offline\pack.ps1
```

The bundle is written next to the project, in `D:\ttm\idcp-offline`. To write it somewhere else (for example straight to a USB drive), add `-Out E:\idcp-offline`.

The script prints a line for each part it starts (`=== Images ...`, `=== Npm ...`). It ends with a table of what is in the bundle, and with warnings if something could not be downloaded.

**If it stops** (network error, Docker not running): fix the cause and run the same command again. Files that are already in the bundle are not downloaded again.

**Check:** the last lines say `The bundle is in ...`. Open `CONTENTS.txt` in the bundle: it lists each folder with its size, and under *Not complete* anything that is missing.

## 3. What is in the bundle

| Folder | What it holds | Used by |
|---|---|---|
| `IDCP\` | the project (with `node_modules` for Windows; without your data and without `runtime\tests\cloud.env`) | every guide |
| `images\idcp-core.tar` | the container images: `idcp-api`, `idcp-ray`, `idcp-search`, `idcp-web`, `idcp-web-dev`, `mongo:7`, `bitnamilegacy/minio` | Docker, Kubernetes |
| `npm-cache\` | every npm package of the web app and the server, for Windows and Linux | developing, CentOS without Docker |
| `python\wheels-windows\` | every Python package, for Windows (Python 3.12) | Windows without Docker, tests |
| `python\wheels-linux\` | every Python package, for CentOS 8 (Python 3.12), with Ray | CentOS without Docker |
| `windows\` | installers: Node.js, Python, Docker Desktop, WSL, Git, the Visual C++ runtime; MongoDB, mongosh, Elasticsearch and its ICU plugin as zip files | Windows |
| `linux\rpms\` | Docker, nginx and what they depend on, as a package repository `dnf` can use offline | CentOS |
| `linux\` | Node.js, Python 3.12 (a ready-made folder), MongoDB, mongosh, Elasticsearch, the ICU plugin, MinIO (`minio`, `mc`) | CentOS without Docker |
| `k8s\` | k3s (a small Kubernetes): its program, its images, its install script, its SELinux package | Kubernetes |
| `CONTENTS.txt` | the list of the above, with sizes and warnings | you |

## 4. Options

| You want | Add to the command |
|---|---|
| only some parts (after a change, or after a failed part) | `-Only Images,Npm` (parts: `Project`, `Images`, `Npm`, `Python`, `Windows`, `Linux`, `K8s`) |
| the test databases too (PostgreSQL, Kafka and the others that `docker compose --profile connectors` starts): about 15 GB more | `-WithTestSystems` |
| packages for CentOS Stream 9 / RHEL 9 in place of CentOS 8 | `-LinuxImage quay.io/centos/centos:stream9 -MongoLinux rhel90 -El el9` |
| another version of a program | `-NodeLine latest-v22.x`, `-PythonVersion 3.12.10`, `-MongoVersion 7.0.14`, `-ElasticVersion 8.15.3`, `-K3sVersion v1.31.4+k3s1` |

**The Linux packages are made for CentOS 8** (CentOS Linux 8, CentOS Stream 8, and the systems built like it: RHEL 8, Rocky Linux 8, AlmaLinux 8). CentOS 8's own package servers are closed, so the RPM packages come from AlmaLinux 8, which is made to match it, and the Python packages are built for its system libraries (glibc 2.28). For **CentOS Stream 9 / RHEL 9** make the bundle with `-LinuxImage quay.io/centos/centos:stream9 -MongoLinux rhel90 -El el9`. CentOS 7 cannot run Node.js 22 or Python 3.12, so IDCP can run there only in Docker.

## 5. Copy the bundle

Copy the whole `idcp-offline` folder to a USB drive or a network share.

- A USB drive must be formatted as **exFAT or NTFS**: `idcp-core.tar` is larger than 4 GB, which FAT32 cannot hold.
- On the other machine, put it in a simple place without spaces in the path. The guides use `C:\idcp-offline` (Windows) and `/opt/idcp-offline` (CentOS).

**Check (on the other machine):** `idcp-offline\CONTENTS.txt` opens, and `images\idcp-core.tar` has the same size as on the first PC.

## 6. When IDCP changes later

After a change to the code, bring the bundle up to date and copy it again:

| What changed | Run |
|---|---|
| only code (`server\`, `runtime\`, `frontend\src\`) | `-Only Project` copies the project again. The machine without internet then puts the code into its images itself: [docker.md](docker.md), *Update the code without internet* |
| a library (`package.json`, `requirements-*.txt`, a Dockerfile) | `-Only Project,Images,Npm,Python` |
| everything | the command of step 2 again |

## 7. Next

Go to the guide of the machine you install on: [windows.md](windows.md), [centos.md](centos.md) or [kubernetes.md](kubernetes.md).
