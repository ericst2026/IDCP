# IDCP in Docker: reference

This page is for looking things up once IDCP runs in Docker. To install it, follow [windows.md](windows.md) (part A) or [centos.md](centos.md) (part A).

All commands are run in the project folder (`C:\idcp\IDCP` or `/opt/idcp/IDCP`).

---

## Quick way: one command

From the release kit, one script loads the images, makes the keys, starts IDCP and checks it. Docker must be installed and running (on CentOS 8 the script installs Docker from the kit itself). The images are not in the kit: they are files of their own (`idcp-api-<version>.tar.gz` and the others the kit's `IMAGES.txt` names, each with its `.sha256` file). Copy them into a folder `images` next to the kit folder (`C:\images` or `/opt/images`); the script finds them there.

| You want | Windows (PowerShell) | CentOS (terminal) |
|---|---|---|
| production: everything inside the containers | `powershell -ExecutionPolicy Bypass -File C:\idcp-kit\scripts\install-windows-docker.ps1` | `sudo bash /opt/idcp-kit/scripts/install-centos-docker.sh` |
| development: the code is read from your folders, the web app's dev server on port 5280 (needs the **development kit**: [offline-development.md](offline-development.md)) | `powershell -ExecutionPolicy Bypass -File <the development kit>\scripts\dev-docker.ps1` | `sudo bash <the development kit>/scripts/dev-docker.sh` |

The scripts can be run again at any time, also to start IDCP after a restart of the machine. What they do, step by step: [windows.md](windows.md) and [centos.md](centos.md), part A.

---

## The two ways to start

| | Development | Production |
|---|---|---|
| Start command | `docker compose up -d --no-build --scale ray-worker=2` | `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=2` |
| The code comes from | the folders `server/`, `runtime/`, `examples/` on your machine | inside the images |
| After a code change | restart that part | put the code into the images (below), start again |
| The web app | a dev server on port **5280**: `docker compose --profile ui up -d --no-build web-dev`, or `npm run dev` in `frontend/` | the container `idcp-web` on port **80** |
| `.env` must have | `IDFP_SECRET_KEY` | `IDFP_SECRET_KEY`, `IDFP_JWT_SECRET`, `IDFP_WORKER_TOKEN` |

In production, every later `docker compose` command needs the same two `-f` options. To avoid typing them, add this line to `.env`:

```
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
```

(On Windows write `;` in place of `:`.) After that, plain `docker compose up -d --no-build --scale ray-worker=2` means production.

`--no-build` stops Docker from trying to build a missing image, which cannot work without internet. Without it, a missing image gives a long confusing error; with it, a short one that names the image.

## The containers

| Container | What it is | Port on your machine |
|---|---|---|
| `idcp-mongo` | MongoDB: the platform's database | 27027 |
| `idcp-minio-cold` | cold storage: raw files | 9300 (console 9301) |
| `idcp-minio-warm` | warm storage: run work areas | 9310 (console 9311) |
| `idcp-ray-head` | Ray head: coordinates; run drivers live here | 8266 (dashboard) |
| `idcp-ray-worker-N` | Ray workers: do the work | |
| `idcp-api` | the API | 8080 |
| `idcp-search` | the search node (Elasticsearch + ICU) | 9201, from this machine only |
| `idcp-seed` | runs once at the first start, then exits | |
| `idcp-web` | the web app, production only | 80 (`IDFP_WEB_PORT`) |
| `idcp-web-dev` | the web app's dev server, only with `--profile ui` | 5280 |

The hot tier is not a container: it is the folder `data/hot` in the project (`IDFP_HOT_DIR` in production).

### The Ray image

Ray has **one** image, `idcp-ray`, for the head and the workers. Its Python libraries are listed in `runtime/requirements-ray.txt`. Its start script picks the role from the environment variables:

| Role | When | Settings (environment variables) |
|---|---|---|
| head | `RAY_ROLE=head`, or no `RAY_ADDRESS` | `NUM_CPUS` and `NUM_GPUS` (default `0`: it only coordinates); dashboard on port 8265 |
| worker | `RAY_ROLE=worker`, or `RAY_ADDRESS` is set | `RAY_ADDRESS` (default `ray-head:6379`), `NUM_CPUS` (default `4`), `NUM_GPUS` (default: the GPUs the container sees) |

Both roles also take `NODE_IP`: the machine's own address, when Ray cannot find it by itself (for example a machine with several network cards). In `docker-compose.yml` the services `ray-head` and `ray-worker` set `RAY_ROLE`.

So one more worker needs only the image and the head's address. On the same machine, in IDCP's network:

```bash
docker run -d --restart unless-stopped --shm-size=2g --network idcp_default \
  -e RAY_ADDRESS=ray-head:6379 -e NUM_CPUS=4 idcp-ray:dev
```

(Production: use the kit's version in place of `dev`, and add `-v /opt/idcp/IDCP/data/hot:/data/hot` so that the worker sees the hot tier.)

**Check:** `docker exec idcp-ray-head ray status` lists one more node under *Active*.

Ray on **other machines** (a worker per server, GPU servers, a cluster of its own): [ray-cluster.md](ray-cluster.md), step by step.

The usual way to get more workers stays `--scale ray-worker=3`. `IDFP_WORKER_CPUS` in `.env` sets how many steps each of those workers runs at once (default 4).

## Settings in `.env`

| Line | Meaning | Default |
|---|---|---|
| `IDFP_SECRET_KEY` | master key that encrypts stored passwords. Keep a copy apart from backups | none: set it |
| `IDFP_JWT_SECRET` | signs sign-in tokens. Required in production | a development value |
| `IDFP_WORKER_TOKEN` | lets the Ray workers talk to the API. Required in production | a development value |
| `IDFP_TIMEZONE` | the UTC offset schedules run at: `UTC` or for example `+09:00` | `UTC` |
| `IDFP_SEARCH_HEAP` | Java memory of the search node; the machine needs about twice that free | `1g` (use `2g` to `4g` on a server) |
| `IDFP_SEARCH_URL` | the search node's address. Empty: search runs on MongoDB | `http://search:9200` |
| `IDFP_WEB_PORT` | the web app's port, production | `80` |
| `IDFP_HOT_DIR` | the hot tier's folder, production | `./data/hot` |
| `IDFP_RAY_DASHBOARD_PUBLIC` | the Ray dashboard as browsers reach it, production | `http://localhost:8266` |
| `IDFP_WORKER_CPUS` | how many steps one Ray worker runs at once | `4` |
| `IDCP_VERSION` | the tag of the IDCP images to run. A release kit's install sets it to the kit's version | `dev` |

The search settings (`IDFP_SEARCH_URL` and the scan and content-search limits) are only the first values: after the first start an admin changes them under **Admin → Settings → Search**.

**Your own admin email and password in place of the defaults:** before the **first** start, add them to the `api` service in `docker-compose.yml` (and the same two lines to the `seed` service):

```yaml
    environment:
      IDFP_ADMIN_EMAIL: admin@your-organization.example
      IDFP_ADMIN_PASSWORD: a-long-password
```

The admin account is created only once, when none exists. Later, change the password in the app.

## Everyday commands

| You want to | Command |
|---|---|
| see what is running | `docker compose ps` |
| stop IDCP (keeps all data) | `docker compose stop` |
| see a part's log | `docker compose logs -f api` (or `ray-worker`, `search`, `seed`, `web`) |
| more or fewer workers | the start command with `--scale ray-worker=3` |
| restart the server after changing `server/` (development) | `docker compose restart api` |
| restart the workers after changing `runtime/` (development) | `docker compose restart ray-head ray-worker` |
| start completely fresh (**deletes all IDCP data**) | `docker compose down -v`, then the start command |

**Your data is kept** between restarts: it lives in Docker volumes (`idfp_mongo-data`, `idfp_minio-cold-data`, `idfp_minio-warm-data`, `idfp_search`) and in `data/hot`.

## Change a port

Another program using one of IDCP's ports makes the start fail with *port is already allocated*.

- In `docker-compose.yml`, find the line with that port, for example `"8080:8000"`, and change only the **first** number: `"8081:8000"`.
- The web app in production: `IDFP_WEB_PORT=8088` in `.env`.
- The web app in development: `port: 5280` in `frontend/vite.config.js`. If you changed the API's 8080 and run `npm run dev` yourself, start it with the new address: `$env:IDFP_API="http://localhost:8081"; npm run dev` (PowerShell) or `IDFP_API=http://localhost:8081 npm run dev` (Linux).

## Update the code without internet

In production the code is inside the images. The normal Dockerfiles download libraries, so they cannot be built without internet. `docker/offline-update.Dockerfile` starts from the images you already have and only copies the code in:

```bash
V=$(cat VERSION)        # the tag of your images: the kit's version, for example 1.1.0 (dev for images you built yourself)
docker build -f docker/offline-update.Dockerfile --build-arg TAG=$V --target api -t idcp-api:$V .
docker build -f docker/offline-update.Dockerfile --build-arg TAG=$V --target ray -t idcp-ray:$V .      # head and workers
```

(A GPU cluster: its image `idcp-ray-gpu-ocrfix` is not updated this way. It is made in the ocrfix project; for new code, it is built again there with its `build.sh` and IDCP's new `runtime/idfp` and `runtime/flowsdk`, on a Ray machine that has the old image, without downloading anything. For a test, the containers can also get the new run code mounted: [ray-cluster.md](ray-cluster.md), step 9.0.)

For the web app, build its pages first. With Node.js on the machine: `npm run build` in `frontend/`. Without it, use the dev image (it is in the development kit):

```bash
docker run --rm -v "$PWD/frontend/src:/app/frontend/src" -v "$PWD/frontend/index.html:/app/frontend/index.html" -v "$PWD/frontend/dist:/app/frontend/dist" idcp-web-dev:dev npm run build
docker build -f docker/offline-update.Dockerfile --build-arg TAG=$V --target web -t idcp-web:$V .
```

(In PowerShell write `${PWD}` in place of `$PWD`.) Then start again with the production start command: Docker replaces the containers whose image changed.

A **new library** (a change in `package.json` or `requirements-*.txt`) cannot be added this way. Build the images on the PC with internet and make the kit again ([offline-bundle.md](offline-bundle.md)). The libraries of the Ray image are listed in `runtime/requirements-ray.txt`: edit that file, then build.

## Extra test data

The seed installs small samples. Two flows need more.

**`pdf-ocr-loadtest`** needs 300 generated PDFs (about 5,400 pages) in cold storage. The generator needs the Python package `fpdf2`, which is not in the images: this command needs **internet**.

```bash
docker run --rm --network idcp_default -v "$PWD/tools:/gen:ro" \
  -e S3_URL=http://minio-cold:9000 -e S3_KEY=idfp-cold -e S3_SECRET=idfp-cold-secret \
  idcp-ray:dev bash -c "pip install -q fpdf2 && python /gen/generate_test_pdfs.py"
```

It ends with `done: 300 documents, 5447 pages`. Check under **Storage → cold → Browse → loadtest**.

**The Nemotron flows** (`nemotron-dag-test`, `nemotron-math-test`) need the Nemotron sample dataset in cold storage under `nemotron/`. Copy it from a machine that has it (next section), or upload it with the MinIO console: http://localhost:9301, user `idfp-cold`, password `idfp-cold-secret`, bucket `cold`, folder `nemotron/`.

**The connector test systems** (PostgreSQL, MariaDB, Kafka and the others, for trying data sources): `docker compose --profile connectors up -d`. Without internet their images come from the kit made with `-WithTestSystems`: `docker load -i idcp-test-systems.tar`.

## Move your data from another machine

The seed gives a new machine the operators and flows at their first version. Your **run history, data asset versions, users, docs edits and stored files** are not in the seed. To move them:

**On the old machine** (IDCP running):

```bash
docker exec idcp-mongo mongodump --archive --gzip --db idfp > idfp-db.archive.gz
docker exec idcp-mongo mongodump --archive --gzip --db idfp_demo > idfp_demo.archive.gz     # the demo databases (optional)
```

Copy the cold and warm storage with the MinIO consoles (ports 9301 and 9311: select folders → Download). Copy the folder `data/hot` as it is. Copy the old machine's **`IDFP_SECRET_KEY`** too: stored passwords can only be read with the key they were saved with.

**On the new machine**, after its first start:

```bash
docker exec -i idcp-mongo mongorestore --archive --gzip --drop --nsInclude "idfp.*" < idfp-db.archive.gz
docker exec -i idcp-mongo mongorestore --archive --gzip --drop --nsInclude "idfp_demo.*" < idfp_demo.archive.gz
docker compose restart api
```

Upload the storage folders with the MinIO consoles, and copy `data/hot` back. (In Windows PowerShell `<` does not work: use Git Bash, or `cmd /c "docker exec -i idcp-mongo mongorestore ... < idfp-db.archive.gz"`.)

## Several API instances

Two or more API instances keep IDCP working if one stops. They must share `IDFP_JWT_SECRET`, `IDFP_WORKER_TOKEN` and `IDFP_SECRET_KEY` (all in `.env`). Add a second API container with a file `docker-compose.override.yml`:

```yaml
services:
  api-2:
    image: idcp-api:dev
    command: node src/index.js
    environment:
      IDFP_MONGO_URI: mongodb://mongo:27017/idfp
      IDFP_RAY_DASHBOARD: http://ray-head:8265
      IDFP_API_URL_FOR_WORKERS: http://api:8000
      IDFP_DRIVER_LAUNCHER: ray
      IDFP_JWT_SECRET: ${IDFP_JWT_SECRET}
      IDFP_WORKER_TOKEN: ${IDFP_WORKER_TOKEN}
      IDFP_SECRET_KEY: ${IDFP_SECRET_KEY}
    volumes:
      - ./data/hot:/data/hot
    depends_on: [mongo]
```

and put a load balancer in front of `api` and `api-2`. Only one instance runs schedules and backups at a time; if it stops, another takes over within 30 seconds (Docs → Administration → *Running several API instances*).

## Problems

| Problem | What to do |
|---|---|
| `docker: command not found` / *cannot connect to the Docker daemon* | Docker is not running: start Docker Desktop (Windows) or `sudo systemctl start docker` (CentOS) |
| *port is already allocated* | another program uses that port: *Change a port* above |
| compose tries to *pull* an image and fails | that image is not on this machine: load its file, for example `idcp-ray-<version>.tar.gz` (the install guide's *Load the images* step; `scripts/load-images.sh` in the kit loads every file the kit's `IMAGES.txt` names) |
| *required variable IDFP_JWT_SECRET is missing* | production needs the three keys in `.env` |
| the seed log keeps saying *waiting for services* | normal for 1 to 2 minutes. Longer: `docker compose ps` shows which container is not running, `docker compose logs <name>` shows its error |
| the web app says it cannot reach the server | open http://localhost:8080/api/health; if it does not answer: `docker compose logs api` |
| **Dashboard → Ray workers** shows 0 workers | start again with `--scale ray-worker=2`; `docker compose logs ray-worker` |
| runs stay *queued* | the Ray workers are missing or full: the line above; the Ray dashboard (port 8266) shows them |
| a worker restarts by itself / runs fail with *worker crashed* | too little memory: give Docker more, or use one worker (`--scale ray-worker=1`) |
| a change in `server/` or `runtime/` is not used | development: restart that part. Production: *Update the code without internet* |
| after `docker compose up`, only 1 worker is left | every `up` needs `--scale ray-worker=2` again, or it goes back to 1 |
