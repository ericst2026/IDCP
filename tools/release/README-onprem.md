# IDCP @VERSION@: release kit

Everything needed to install and run IDCP @VERSION@ on machines **without internet access**: the container images,
the files for Docker Compose, Kubernetes and systemd, the installers of Docker and of the programs IDCP needs, and
the install scripts. Made @DATE@.

To develop IDCP offline, use the other kit: `idcp-devkit-@VERSION@.tar`.

## 1. Check the kit

On Linux (and in Git Bash on Windows):

```bash
sha256sum -c idcp-onprem-@VERSION@.tar.sha256        # must say: OK
tar -xf idcp-onprem-@VERSION@.tar
cd idcp-onprem-@VERSION@
sha256sum -c SHA256SUMS --quiet                      # silent when every file is intact
```

On Windows in PowerShell:

```powershell
(Get-FileHash idcp-onprem-@VERSION@.tar).Hash        # the same letters and digits as in idcp-onprem-@VERSION@.tar.sha256
tar -xf idcp-onprem-@VERSION@.tar
cd idcp-onprem-@VERSION@
```

## 2. Install: one command

Run the command of your case inside the kit folder. Each script checks the machine, installs what is missing from
the kit, makes the keys, starts IDCP and ends with a check: health, sign-in and one example run.

| Where | Command | Step by step |
| --- | --- | --- |
| CentOS 8 with Docker | `sudo bash scripts/install-centos-docker.sh` | `docs/install/centos.md`, part A |
| CentOS 8 without Docker (systemd) | `sudo bash scripts/install-centos-native.sh` | `docs/install/centos.md`, part B |
| Kubernetes (k3s on CentOS 8, or a cluster you have) | `sudo bash scripts/install-k8s.sh` | `docs/install/kubernetes.md` |
| Windows with Docker Desktop | `powershell -ExecutionPolicy Bypass -File scripts\install-windows-docker.ps1` | `docs/install/windows.md`, part A |
| Windows without Docker (one PC, for trying) | `powershell -ExecutionPolicy Bypass -File scripts\install-windows-native.ps1` | `docs/install/windows.md`, part B |

`INSTALL.md` says the same in a few more lines. Which way to choose: `docs/install-guide.md`.

When the script ends, open the address it prints and sign in as `admin` / `admin1234`. Change that password first.

## 3. What is in the kit

| Folder | Files | Size |
| --- | --- | --- |
@CONTENTS@

| Folder | What it is |
| --- | --- |
| `images/` | `idcp-images-@VERSION@.tar.gz`: the container images, linux/amd64 (`idcp-api`, `idcp-web`, `idcp-ray-head`, `idcp-ray-worker`, `idcp-search`, all with the tag `@VERSION@`; `mongo:7`; `bitnamilegacy/minio`). Its checksum and the list of the images are next to it |
| `compose/` | `docker-compose.yml`, `docker-compose.prod.yml` and `env.example`: IDCP with Docker Compose |
| `k8s/` | the Kubernetes files (`kubectl apply -k k8s`), naming the images of this version |
| `systemd/` | the service files, `idcp.env.example` and `nginx.conf` for CentOS 8 without Docker |
| `app/` | the IDCP source of this version (server, runtime, web app, examples): installs without Docker run it, and the install scripts copy it to the install folder |
| `installers/windows/` | Docker Desktop and WSL; for IDCP without Docker: Node.js, Python 3.12, the Visual C++ runtime, MongoDB, the search node (Elasticsearch with its ICU plugin) |
| `installers/linux/` | for CentOS 8 without Docker: Node.js, Python 3.12, MongoDB, MinIO, the search node |
| `installers/linux/el8/rpms/` | a package repository for CentOS 8: Docker 26.1 with Compose, nginx, git and what they need. `dnf` uses it without internet access |
| `installers/k3s/` | k3s (a small complete Kubernetes) with its own images, for a machine that has no cluster |
| `npm-cache/`, `wheels/` | the npm and Python packages of the server, the web app and the runtime, for installs without Docker |
| `scripts/` | the install scripts; `load-images.sh` and `load-images.ps1` (also into k3s: `--containerd`, or to your registry); `make-secrets.sh` and `make-secrets.ps1`; the scripts that made this kit |
| `docs/` | the install guides |
| `SHA256SUMS` | the checksum of every file |

`installers/VERSIONS.txt` lists every installer with its version.

## 4. Not in this kit

@MISSING@

## 5. By hand

```bash
bash scripts/load-images.sh                    # the images into Docker
bash scripts/load-images.sh --containerd       # the images into k3s (on every node)
bash scripts/load-images.sh registry.example.internal/idcp      # ... and pushed to your registry

mkdir -p /opt/idcp/IDCP && cp compose/*.yml /opt/idcp/IDCP/ && cp compose/env.example /opt/idcp/IDCP/.env
cd /opt/idcp/IDCP && bash <the kit>/scripts/make-secrets.sh .env
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=2
```

One more Ray worker needs only its image and the head's address (here on the same machine, in IDCP's network):

```bash
docker run -d --restart unless-stopped --shm-size=2g --network idcp_default \
  -e RAY_ADDRESS=ray-head:6379 -e NUM_CPUS=8 idcp-ray-worker:@VERSION@
```

Workers on other machines must reach the head, and the head them, on every port: use Kubernetes for that
(`docs/install/kubernetes.md`).
