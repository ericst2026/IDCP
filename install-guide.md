# IDCP install guide (for a new machine)

This guide sets up IDCP from scratch on another computer, step by step. It assumes no prior experience with Docker or Node.js. Follow the steps in order; each ends with a check so you know it worked.

**What you will have at the end:** the IDCP web app at http://localhost:5280, with all the standard operators, the example flows, demo databases and sample files already installed.

**Time needed:** about 1 hour, most of it waiting for downloads and the first build.

---

## 0. What IDCP is made of (so the steps make sense)

IDCP runs as a set of programs ("containers") managed by **Docker**, plus the web page you open in a browser:

| Part | What it does | Runs in |
|---|---|---|
| MongoDB | the platform's database (flows, operators, runs, users) | Docker |
| MinIO cold, MinIO warm | file storage (raw files; run work areas) | Docker |
| Ray head + 2 Ray workers | the machines that do the work | Docker |
| API | the server the web app talks to | Docker |
| search node | Elasticsearch: the copy of the metadata the Search page and the top-bar search use (optional: without it, search runs on MongoDB) | Docker |
| seed | runs once at the first start: fills in operators, flows, demo data | Docker |
| UI | the web app | Node.js on your computer |

You install **Docker Desktop** (for everything in Docker) and **Node.js** (for the web app). Docker builds the rest itself.

---

## 1. Check the computer

| | Minimum | Recommended |
|---|---|---|
| Operating system | Windows 10/11 (64-bit), macOS 12+, or Linux | |
| Memory (RAM) | 16 GB (Docker gets 8 GB) | 32 GB |
| Free disk space | 30 GB | 50 GB |
| CPU | 4 cores | 8 cores or more |
| Internet | needed for the first build (downloads about 6 GB) | |

**Windows only:** virtualization must be on (it usually is). Check: open **Task Manager → Performance → CPU**; it should say *Virtualization: Enabled*. If not, enable it in the computer's BIOS (search the web for your computer model + "enable virtualization").

---

## 2. Install Docker Desktop

1. Download Docker Desktop from https://www.docker.com/products/docker-desktop/ and run the installer.
2. **Windows:** when asked, keep **"Use WSL 2 instead of Hyper-V"** ticked. If the installer asks to install or update WSL, say yes; restart the computer when asked.
3. Start **Docker Desktop** and wait until it says **Engine running** (bottom left).
4. Give Docker enough memory: **Settings (gear icon) → Resources**:
   - Windows with WSL 2: memory is managed by WSL; the default (half of your RAM) is fine with 16 GB or more.
   - macOS / Linux: set **Memory** to at least **8 GB** and **CPUs** to at least **4**, then **Apply & restart**.

**Check:** open a terminal (Windows: **PowerShell**; macOS: **Terminal**) and type:

```bash
docker --version
docker compose version
```

Both should print a version number. If you see *command not found* or *cannot connect to the Docker daemon*, Docker Desktop is not running yet: start it and wait for *Engine running*.

---

## 3. Install Node.js (for the web app)

1. Download the **LTS** version (20 or newer) from https://nodejs.org/ and run the installer with the default options.
2. Close and reopen your terminal (so it finds the new program).

**Check:**

```bash
node --version     # v20.x or newer
npm --version
```

---

## 4. Copy the project to the new machine

The project is the folder **`IDCP`** (on the original machine: `D:\ttm\IDCP`). Some internal names keep the old short name `idfp`: the database, the data volumes, the `idfp://` storage addresses and the `IDFP_*` settings.

1. On the **original machine**, copy the `IDCP` folder to a USB drive, a network share or a zip file. You can **leave out** these sub-folders (they are big and rebuilt automatically):
   - `frontend/node_modules`
   - `frontend/dist`
   - `server/node_modules`
   - `runtime/.venv`
   - every `__pycache__` folder
2. On the **new machine**, put it somewhere simple, without spaces in the path, for example:
   - Windows: `C:\idcp\IDCP`
   - macOS / Linux: `~/idcp/IDCP`

**Check:** the folder contains `docker-compose.yml`, `install-guide.md`, and the folders `server`, `frontend`, `runtime`, `docker`.

All following commands are run **inside this folder**. In your terminal:

```bash
cd C:\idcp\IDCP          # Windows (PowerShell)
cd ~/idcp/IDCP           # macOS / Linux
```

---

## 5. Make sure the ports are free

IDCP uses these ports on your computer. Another program using one of them makes the start fail.

| Port | Used by |
|---|---|
| 5280 | the web app |
| 8080 | the API |
| 8266 | the Ray dashboard |
| 27027 | MongoDB |
| 9300, 9301 | MinIO cold (storage, console) |
| 9310, 9311 | MinIO warm (storage, console) |
| 9201 | the search node (only reachable from this computer) |

**Check (Windows PowerShell):**

```powershell
netstat -ano | findstr ":5280 :8080 :8266 :27027 :9300 :9301 :9310 :9311 :9201"
```

**Check (macOS / Linux):**

```bash
lsof -i :5280 -i :8080 -i :8266 -i :27027 -i :9300 -i :9301 -i :9310 -i :9311 -i :9201
```

No output means all are free. If one is taken, either stop that program, or change IDCP's port: in `docker-compose.yml`, find the line with that port (e.g. `"8080:8000"`) and change only the **first** number (e.g. `"8081:8000"`). For the web app's port 5280, change `port: 5280` in `frontend/vite.config.js`; if you change the API's 8080, also start the web app with `IDFP_API=http://localhost:8081` (see step 8).

---

## 6. Build the platform (first time only)

```bash
docker compose build
```

This downloads the base images and installs everything the platform needs: **15 to 40 minutes** the first time, depending on your internet speed. You will see a lot of output; that is normal. It ends with lines like *Image idcp-api:dev Built* and *Image idcp-ray:dev Built*.

**Check:**

```bash
docker image ls | grep idfp          # macOS / Linux
docker image ls | findstr idfp       # Windows
```

You should see `idcp-api` (about 2 GB), `idcp-ray` (about 4 GB) and `idcp-search` (about 2 GB: Elasticsearch with its ICU plugin, which splits words in any language).

**If the build fails** with a network error, just run `docker compose build` again: it continues where it stopped. If it asks for extra privileges ("Buildx bake"), build the two images directly:

```bash
docker build -t idcp-api:dev -f docker/api.Dockerfile .
docker build -t idcp-ray:dev -f docker/ray.Dockerfile .
docker build -t idcp-search:dev -f docker/search.Dockerfile docker
```

**Installing on a machine without internet?** Build the images on a machine **with** internet first, because the
build downloads things (for the search node: the Elasticsearch image and its ICU plugin). Then save them to a file,
copy the file over, and load it there:

```bash
docker save -o idcp-images.tar idcp-api:dev idcp-ray:dev idcp-search:dev mongo:7 bitnamilegacy/minio:2025.4.22
docker load -i idcp-images.tar          # on the machine without internet
```

**Memory for the search node.** It uses 1 GB of Java memory by default (enough to try IDCP). For production, put
`IDFP_SEARCH_HEAP=2g` (2g to 4g) in the `.env` file of step 7. The machine needs about twice that much free memory
for it.

**The search settings are set in the app.** `IDFP_SEARCH_URL` (the search node's address, `http://search:9200` in
`docker-compose.yml`) and the other search and scan variables (`IDFP_SEARCH_TIMEOUT_MS`,
`IDFP_SEARCH_RECONCILE_MINUTES`, `IDFP_SEARCH_URL_FOR_WORKERS`, `IDFP_SCAN_MAX_SECONDS`, `IDFP_SCAN_CONCURRENT`,
`IDFP_CONTENT_CHECK_MINUTES`) are only the first values. After the first start, an admin changes them in
**Admin → Settings → Search**: turn the search node off or on, point IDCP at your own Elasticsearch cluster (with a
user and password or an API key), and set the limits. Only `IDFP_SEARCH_HEAP` and the index names
(`IDFP_SEARCH_INDEX`, `IDFP_CONTENT_INDEX_PREFIX`) stay in `.env`.

**Content search needs nothing extra.** The language of each text is detected inside the Ray image
(`py3langid`, installed by `docker/ray.Dockerfile` with its model inside the package): it works without internet once
the image is built.

---

## 7. Start the platform

**First, create the master key** that encrypts stored passwords and keys. In the project folder, create a file named `.env` with one line (use your own random key):

```bash
openssl rand -base64 32          # prints a key, e.g. 3q9V...=
```

```
IDFP_SECRET_KEY=3q9V...=
```

(No `openssl`? Any 32+ random characters work.) Keep a copy of this key somewhere safe and **apart from backups**: without it, the passwords stored in IDCP cannot be read. Details: Administration → *Stored secrets: the master key*.

```bash
docker compose up -d --scale ray-worker=2
```

This starts everything in the background (`-d`), with **2 Ray workers**. The first start also runs the **seed**, which installs:

- the storage backends (cold, warm, hot) and the data sources (demo-mongo, crm-mongo, warehouse-mongo, nemotron-mongo);
- the demo data (orders, customers) and sample PDFs;
- all operators (version 1.0.0) and all flows (version 1);
- the user accounts.

**Wait for the seed to finish** (1 to 3 minutes):

```bash
docker compose logs -f seed
```

Wait until the last line is **`seed complete`**, then press **Ctrl+C** (this only stops watching the log, not the seed).

**Check that everything is running:**

```bash
docker compose ps
```

You should see `idcp-api`, `idcp-mongo`, `idcp-minio-cold`, `idcp-minio-warm`, `idcp-ray-head`, `idcp-ray-worker-1`, `idcp-ray-worker-2`, `idcp-search` with state **running** (the `idcp-seed` container has finished and is not listed, or shows *exited*).

And open http://localhost:8080/api/health in your browser: it should show `"status":"ok","db":"connected"`.

---

## 8. Start the web app

In a **new terminal** (keep it open while you use IDCP), inside the project folder:

```bash
cd frontend
npm install          # first time only: downloads the web app's libraries (1-3 minutes)
npm run dev
```

It prints something like `Local: http://localhost:5280/`. Leave this terminal open.

(If you changed the API port in step 5, start it with `IDFP_API=http://localhost:8081 npm run dev` on macOS / Linux, or in PowerShell `$env:IDFP_API="http://localhost:8081"; npm run dev`.)

---

## 9. Sign in and check

1. Open **http://localhost:5280** in your browser.
2. Sign in with User ID **`admin`** (or `admin@idfp.local`) and password **`admin1234`**.
3. **Change the password now:** the round initial at the top right → **Account → Password**.

The accounts a new installation has (sign in with the User ID or the email):

| User ID | Email | Password | Role |
|---|---|---|---|
| `admin` | `admin@idfp.local` | `admin1234` | admin |
| `engineer` | `engineer@idfp.local` | `engineer1234` | engineer (demo account) |
| `viewer` | `viewer@idfp.local` | `viewer1234` | viewer (demo account) |

These passwords are public (they are in this guide): change the admin password now, and change or disable the two demo accounts under **Admin → Users** (on a real server, disable them).

**Your own admin email and password instead of the defaults:** before the **first** start (step 7), add them to the `api` service in `docker-compose.yml` (and the same two lines to the `seed` service):

```yaml
    environment:
      IDFP_ADMIN_EMAIL: you@yourcompany.com
      IDFP_ADMIN_PASSWORD: a-long-password
```

The admin account is created only once, when none exists: changing these lines later does nothing (change the password in the app).

**Check that the platform works:**

1. **Dashboard → Ray workers**: *reachable*, **2 workers**, 8 CPUs.
2. **Storage**: cold, warm and hot are **up**.
3. **Flows → example-db-to-db → Run → Run**: the run page opens; after a few seconds it shows **succeeded**.
4. **Flows → pdf-ocr → Run → Run**: processes the sample PDFs (about 1 minute) and ends **succeeded**.

If all four work, the installation is complete.

---

## 10. Everyday use

| You want to | Command (in the project folder) |
|---|---|
| start IDCP after a restart of the computer | start Docker Desktop, then `docker compose up -d --scale ray-worker=2`, then in `frontend`: `npm run dev` |
| stop IDCP (keeps all data) | `docker compose stop` (and Ctrl+C in the web app's terminal) |
| see what is running | `docker compose ps` |
| see the server's log | `docker compose logs -f api` |
| more or fewer workers | `docker compose up -d --scale ray-worker=3` |
| restart the server after changing code in `server/` | `docker compose restart api` |
| restart the workers after changing code in `runtime/` | `docker compose restart ray-head ray-worker` |

**Your data is kept** between restarts (it lives in Docker volumes and in `data/hot`). `docker compose down -v` **deletes all data** (database, storage): only use it to start over completely.

---

## 11. Optional: extra test data

The seed installs small samples. Two flows need more data:

**`pdf-ocr-loadtest` (300 generated PDFs, about 5,400 pages).** Generate them into cold storage:

```bash
# macOS / Linux / Git Bash
docker run --rm --network idcp_default -v "$PWD/tools:/gen:ro" \
  -e S3_URL=http://minio-cold:9000 -e S3_KEY=idfp-cold -e S3_SECRET=idfp-cold-secret \
  idcp-ray:dev bash -c "pip install -q fpdf2 && python /gen/generate_test_pdfs.py"
```

```powershell
# Windows PowerShell
docker run --rm --network idcp_default -v "${PWD}/tools:/gen:ro" `
  -e S3_URL=http://minio-cold:9000 -e S3_KEY=idfp-cold -e S3_SECRET=idfp-cold-secret `
  idcp-ray:dev bash -c "pip install -q fpdf2 && python /gen/generate_test_pdfs.py"
```

It takes a few minutes and ends with `done: 300 documents, 5447 pages`. Check under **Storage → cold → Browse → loadtest**.

**The Nemotron flows** (`nemotron-dag-test`, `nemotron-math-test`) need the Nemotron sample dataset in cold storage under `nemotron/`. Copy it from the original machine (step 12) or download it again from Hugging Face (`nvidia/Nemotron-Pretraining-Dataset-sample`) and upload it with the MinIO console: http://localhost:9301, user `idfp-cold`, password `idfp-cold-secret`, bucket `cold`, folder `nemotron/`.

---

## 12. Optional: move your existing data from the original machine

The seed gives a new machine the **operators and flows as they are now** (each at its first version). Your **run history, data asset versions, users, docs edits and stored files** are not in the seed. To move them as well:

**On the original machine** (IDCP running), in the project folder:

```bash
# the platform database
docker exec idcp-mongo mongodump --archive --gzip --db idfp > idfp-db.archive.gz
# the demo / example databases (optional)
docker exec idcp-mongo mongodump --archive --gzip --db idfp_demo > idfp_demo.archive.gz
```

Copy the cold and warm storage with the MinIO consoles (http://localhost:9301 and :9311: select folders → Download), or copy the Docker volumes with Docker Desktop (**Volumes** → the `idfp_...` volumes → **Export**). Copy the folder `data/hot` as it is.

**On the new machine**, after step 7:

```bash
docker exec -i idcp-mongo mongorestore --archive --gzip --drop --nsInclude "idfp.*" < idfp-db.archive.gz
docker exec -i idcp-mongo mongorestore --archive --gzip --drop --nsInclude "idfp_demo.*" < idfp_demo.archive.gz
docker compose restart api
```

Upload the storage folders with the MinIO consoles, and copy `data/hot` back into the project folder. (On Windows PowerShell, `<` does not work: use Git Bash for these commands, or `cmd /c "docker exec -i idcp-mongo mongorestore ... < idfp-db.archive.gz"`.)

---

## 12a. Optional: several API instances

For a production server you can run two (or more) API instances, so IDCP keeps working if one stops. They must share the same settings: in `.env`, set `IDFP_JWT_SECRET`, `IDFP_WORKER_TOKEN` and `IDFP_SECRET_KEY` once, used by every instance. Then start a second API container from the same image, for example with a `docker-compose.override.yml`:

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
      - ./runtime:/app/runtime:ro
      - ./data/hot:/data/hot
    depends_on: [mongo]
```

and put a load balancer in front of `api` and `api-2` (for example nginx with an `upstream` of both). Only one instance runs schedules and backups at a time; if it stops, another takes over within 30 seconds (Administration → *Running several API instances*). `docker compose up -d` starts it.

## 13. Troubleshooting

| Problem | What to do |
|---|---|
| `docker: command not found` / *cannot connect to the Docker daemon* | start Docker Desktop and wait for *Engine running* |
| *port is already allocated* when starting | another program uses that port: see step 5 |
| the seed log keeps saying *waiting for services* | normal for up to 1-2 minutes. If it lasts longer: `docker compose ps` to see which container is not running, and `docker compose logs <name>` for its error |
| the web app says it cannot reach the server | check http://localhost:8080/api/health; if it does not answer: `docker compose logs api` |
| **Dashboard → Ray workers** shows 0 workers | `docker compose up -d --scale ray-worker=2`; check `docker compose logs ray-worker` |
| runs stay *queued* | the Ray workers are missing or full: see the line above; the Ray dashboard (http://localhost:8266) shows them |
| a worker restarts by itself / runs fail with *worker crashed* | Docker has too little memory: give it more (step 2), or use one worker: `--scale ray-worker=1` |
| a change in `server/` is not picked up | `docker compose restart api` (file change events from Windows folders are not always seen) |
| a change in `runtime/` is not picked up | `docker compose restart ray-head ray-worker` |
| `npm install` fails | check `node --version` (20 or newer); delete `frontend/node_modules` and run `npm install` again |
| start completely fresh (**deletes all IDCP data**) | `docker compose down -v`, then steps 7 to 9 again |

---

## 14. Where to read next

Once signed in, open **Docs** in the left sidebar: **Overview** has a tour of the screens and a learning path; **Your first flow** and **Writing operators** are hands-on tutorials.
