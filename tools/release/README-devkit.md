# IDCP @VERSION@: development kit

Everything needed to **develop** IDCP on machines without internet access: the source with its full history, the
development images and the images they are built from, every npm and Python package, Node.js, Python, Docker, Git
and an editor. Made @DATE@.

To install IDCP for use, take the other kit: `idcp-onprem-@VERSION@.tar`.

The guide is `docs/offline-development.md`. In short:

## 1. Check the kit

```bash
sha256sum -c idcp-devkit-@VERSION@.tar.sha256        # must say: OK
tar -xf idcp-devkit-@VERSION@.tar
cd idcp-devkit-@VERSION@
sha256sum -c SHA256SUMS --quiet                      # silent when every file is intact
```

On Windows without Git Bash: `(Get-FileHash idcp-devkit-@VERSION@.tar).Hash` must be the same as the text in
`idcp-devkit-@VERSION@.tar.sha256`, then `tar -xf idcp-devkit-@VERSION@.tar`.

## 2. Set up: one command

| Where | Command | It ends with |
| --- | --- | --- |
| Windows with Docker Desktop | `powershell -ExecutionPolicy Bypass -File scripts\dev-docker.ps1` | IDCP running from the code in `C:\idcp\IDCP`, the web app's dev server on http://localhost:5280 |
| Windows without Docker | `powershell -ExecutionPolicy Bypass -File scripts\dev-windows.ps1` | MongoDB, the search node, the API (restarts on a change) and the dev server, each in its own window |
| Linux with Docker (CentOS 8: Docker is installed from the kit) | `sudo bash scripts/dev-docker.sh` | IDCP running from the code in `/opt/idcp/IDCP`, the dev server on port 5280 |

On Windows install Git first (`tools\windows\Git-<version>-64-bit.exe`, keep every default): the scripts take the
source out of `source/idcp.git.bundle` with `git clone`.

## 3. What is in the kit

| Folder | Files | Size |
| --- | --- | --- |
@CONTENTS@

| Folder | What it is |
| --- | --- |
| `source/` | `idcp.git.bundle`: the repository with every branch and its full history (`git clone source/idcp.git.bundle idcp`); `COMMIT.txt` names its last commit |
| `images/` | `idcp-devkit-images-@VERSION@.tar.gz`: the development images (`idcp-api:dev`, `idcp-web-dev:dev`, `idcp-ray-head:dev`, `idcp-ray-worker:dev`, `idcp-search:dev`), `mongo:7`, `bitnamilegacy/minio`, and the images they are built from (`node:22-bookworm-slim`, `nginx:1.27-alpine`, `rayproject/ray:2.49.2-py312`, `elasticsearch:8.15.3`) |
| `npm-cache/` | every npm package of the web app and the server, for Windows and Linux: `npm ci --offline --cache <kit>/npm-cache` |
| `wheels/` | the Python packages (Python 3.12) for Windows and Linux: `pip install --no-index --find-links <kit>/wheels/windows -r <kit>/wheels/requirements-base.txt` |
| `node/`, `python/` | Node.js 22 and Python 3.12 for Windows (installers) and Linux (unpack and use) |
| `installers/` | Docker Desktop and WSL for Windows, Docker for CentOS 8 (a package repository, with git), and the programs for working without Docker: MongoDB, the search node, MinIO |
| `tools/` | Git for Windows, Visual Studio Code |
| `scripts/` | `dev-docker.ps1`, `dev-docker.sh`, `dev-windows.ps1`; `load-images`; the scripts that build the images and make the kits |
| `docs/` | `offline-development.md` and the install guides |
| `SHA256SUMS` | the checksum of every file |

## 4. Not in this kit

@MISSING@
