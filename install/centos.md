# IDCP on CentOS

Two ways, each complete on its own:

| | Part A: with Docker | Part B: without Docker |
|---|---|---|
| Good for | a server that people use; also developing | a server where containers are not allowed |
| How the parts run | containers, started by Docker | programs, started by systemd |
| Effort | small: load the images and start | larger: every program is installed by hand |

If you may choose: use **part A**. It is the way IDCP is built and tested.

**Which CentOS:** these steps are written for **CentOS 8** (CentOS Linux 8 or CentOS Stream 8; the same on RHEL 8, Rocky Linux 8 and AlmaLinux 8), 64-bit Intel/AMD.

CentOS 8 is no longer maintained, and its package servers are closed: `dnf install` cannot download anything even with internet. Everything comes from the kit:

| What | Where it comes from |
|---|---|
| Docker | Docker's own packages for CentOS 8. The last ones are **Docker 26.1** (Docker builds no newer ones for CentOS 8); IDCP works with it |
| nginx and other system packages | AlmaLinux 8 packages, which are made to be the same as CentOS 8's |
| Python 3.12 | a ready-made Python folder (CentOS 8 has no Python 3.12 package) |
| Python packages | built for CentOS 8's system libraries (glibc 2.28) |

For **CentOS Stream 9** (or RHEL 9), fill the download folder with `-LinuxImage quay.io/centos/centos:stream9 -MongoLinux rhel90 -El el9` before the kit is made ([offline-bundle.md](offline-bundle.md), step 2); the steps below are then the same.

Both parts work **without internet** with the release kit, the file `idcp-onprem-<version>.tar` ([offline-bundle.md](offline-bundle.md)). You need a user that may use `sudo`.

**What was tested, and what was not:**

- Tested in an AlmaLinux 8 container without a network: Docker 26.1.3 with Compose 2.27.0 installs from the kit's package repository with the command of step A2; MongoDB 7.0.14 (the `rhel8` build) starts; the Python folder works (Python 3.12, `venv`, `pip`, and `pip` accepts packages built for glibc 2.28).
- Tested on the development machine (Docker Desktop): the kit's checksums, loading the kit's images, and starting IDCP from those images alone on a network without internet. The check list at the end of part A passed there.
- **Not tested:** neither part was run from start to end on a real CentOS machine. Part B as a whole (installing the Python packages for Linux, the search node, nginx, the systemd services) was not run.

If a step fails, see the *Problems* table at the end of the part.

---

# Quick way: one command

Each part of this guide has a script that does all of its steps. First unpack the kit on the server (*Before part A or B* below, steps 1 and 2). Then run **one** of these:

| You want | Command |
|---|---|
| part A: IDCP in Docker, for a server that people use | `sudo bash /opt/idcp-kit/scripts/install-centos-docker.sh` |
| part B: IDCP without Docker | `sudo bash /opt/idcp-kit/scripts/install-centos-native.sh` |
| a development environment in Docker: the code in `/opt/idcp/IDCP`, the web app's dev server on port 5280 | `sudo bash <the development kit>/scripts/dev-docker.sh` (this one needs the **development kit**, `idcp-devkit-<version>.tar`: [offline-development.md](offline-development.md)) |

Each script prints the step it is at, stops at the first error with a message that says what to do, and ends with this guide's checks (the API answers, sign-in works, one example run ends *succeeded*) and the address to open. It makes the keys itself and never shows them. You can run it again: a step that is already done is skipped, and keys that exist are kept.

The scripts are in the kit's `scripts` folder and use the kit they are in. IDCP in another folder than `/opt/idcp`: give the kit folder and the install folder, for example `sudo bash scripts/install-centos-docker.sh /opt/idcp-kit /srv/idcp`.

The rest of this guide is the same work by hand, step by step. Use it to see what the script did, or when a step fails.

---

# Before part A or B: unpack the kit

1. Copy the two files `idcp-onprem-<version>.tar` and `idcp-onprem-<version>.tar.sha256` to the server, into `/opt`. **For part A** (and for Kubernetes, [kubernetes.md](kubernetes.md)) also copy the images. They are not in the kit: each image is a file of its own, in the folder `images` next to the kit (the release folder). Part A needs the six files that the kit's `IMAGES.txt` names, each with its `.sha256` file: `idcp-api-<version>.tar.gz`, `idcp-web-<version>.tar.gz`, `idcp-ray-<version>.tar.gz`, `idcp-search-<version>.tar.gz`, `mongo-7.tar.gz` and `minio-2025.4.22.tar.gz`. They go into the folder `/opt/images`, next to the kit folder of step 2. From a USB drive, for example (here for version 1.1.0):

   ```bash
   lsblk                                  # find the drive, e.g. /dev/sdb1
   sudo mkdir -p /mnt/usb && sudo mount /dev/sdb1 /mnt/usb
   sudo cp /mnt/usb/idcp-onprem-*.tar /mnt/usb/idcp-onprem-*.tar.sha256 /opt/
   sudo mkdir -p /opt/images              # part A: the images
   sudo cp /mnt/usb/images/{idcp-api,idcp-web,idcp-ray,idcp-search}-1.1.0.tar.gz* /mnt/usb/images/{mongo-7,minio-2025.4.22}.tar.gz* /opt/images/
   sudo umount /mnt/usb
   ```

   (A drive formatted as exFAT or NTFS needs the `exfatprogs` or `ntfs-3g` package. If the server cannot read it, copy over the network instead: `scp idcp-onprem-*.tar* user@server:/tmp/`, then `sudo mv /tmp/idcp-onprem-*.tar* /opt/`; the same for the image files, into `/opt/images`.)

   Part B needs no images. The GPU image `idcp-ray-gpu-ocrfix-1.3.1.tar.gz` (11.6 GB) is not needed either: it is for GPU machines of a Ray cluster ([ray-cluster.md](ray-cluster.md)). Nor is the release folder's `models/` (next to the kit): its model folders are uploaded to IDCP storage after the install, for GPU flows (ray-cluster.md, step 9.5).

2. Check the file, unpack it, and give the folder the short name `/opt/idcp-kit` (this guide uses that name):

   ```bash
   cd /opt
   sha256sum -c idcp-onprem-*.tar.sha256          # must say: OK
   sudo tar -xf idcp-onprem-*.tar
   sudo mv idcp-onprem-*/ /opt/idcp-kit
   sudo chown -R $USER: /opt/idcp-kit
   chmod +x /opt/idcp-kit/installers/linux/minio /opt/idcp-kit/installers/linux/mc /opt/idcp-kit/installers/k3s/k3s
   ```

   (The last line makes three programs runnable: a kit made on Windows does not carry that mark. If `sha256sum` does not say `OK`, the file was damaged on the way: copy it again.)

3. Save one long option in a variable. It tells `dnf` to install **only from the kit**, never from the internet. Every `dnf` command below uses it:

   ```bash
   BUNDLE_REPO="--repofrompath=idcp,file:///opt/idcp-kit/installers/linux/el8/rpms --repo=idcp --nogpgcheck --setopt=idcp.module_hotfixes=true"
   ```

   (The variable is gone when you close the terminal: set it again in a new one. Its last part, `module_hotfixes`, is needed: some of the packages belong to CentOS 8 "modules", and without it `dnf` refuses them with *No available modular metadata for modular package*.)

**Check:**

```bash
cat /opt/idcp-kit/README.md
ls /opt/idcp-kit/installers/linux/el8/rpms | head
```

---

# Part A: CentOS with Docker

**What you will have at the end:** IDCP in containers, the web app at `http://<the server>` (port 80), starting again by itself after a reboot.

**Time needed:** about 45 minutes.

## A1. Check the server

| | Minimum | Recommended |
|---|---|---|
| Memory | 16 GB | 32 GB or more |
| Free disk space | 40 GB under `/var/lib/docker`, 20 GB under `/opt` | more, for your data |
| CPU | 4 cores | 8 cores or more |

```bash
cat /etc/os-release | head -2      # CentOS Linux 8 or CentOS Stream 8
free -g | head -2
df -h /var /opt
nproc
```

## A2. Install Docker

1. CentOS 8 may come with Podman, which cannot be installed together with Docker. Remove it if it is there:

   ```bash
   sudo dnf remove -y podman buildah runc containers-common
   ```

2. Install Docker from the kit, start it, and let it start at every boot:

   ```bash
   sudo dnf $BUNDLE_REPO install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo systemctl enable --now docker
   ```

3. Let your user run `docker` without `sudo`:

   ```bash
   sudo usermod -aG docker $USER
   ```

   **Log out and log in again** for this to take effect.

**Check:**

```bash
docker --version
docker compose version
docker ps            # an empty table, no error
```

## A3. Prepare the system

1. The search node (Elasticsearch) needs a higher limit of memory areas:

   ```bash
   echo "vm.max_map_count=262144" | sudo tee /etc/sysctl.d/99-idcp.conf
   sudo sysctl --system
   ```

2. Open the web app's port in the firewall (and 8266 if people should see the Ray dashboard):

   ```bash
   sudo firewall-cmd --permanent --add-port=80/tcp
   sudo firewall-cmd --permanent --add-port=8266/tcp
   sudo firewall-cmd --reload
   ```

**Check:** `sysctl vm.max_map_count` prints `262144`.

## A4. Copy the project

```bash
sudo mkdir -p /opt/idcp
sudo cp -r /opt/idcp-kit/app /opt/idcp/IDCP
sudo chown -R $USER: /opt/idcp
cd /opt/idcp/IDCP
mkdir -p data/hot && chmod -R a+rwX data/hot         # the hot tier: the containers must be able to write here
```

All following commands are run **inside `/opt/idcp/IDCP`**.

## A5. Load the images

The image files are in `/opt/images` (step 1 of *Before part A or B*). Load them all:

```bash
bash /opt/idcp-kit/scripts/load-images.sh
```

It reads the kit's `IMAGES.txt`, finds each file in `/opt/images` (or in `/opt/idcp-kit/images`), checks it against its `.sha256` file and loads it. 5 to 15 minutes; one `Loaded image: ...` line per image. A missing file stops it with its name: copy that file and run it again. (By hand, one file at a time: `docker load -i /opt/images/idcp-api-1.1.0.tar.gz`.)

**Check:** `docker image ls` lists `idcp-api`, `idcp-ray`, `idcp-search` and `idcp-web` (their TAG is the kit's version, for example `1.1.0`, and `dev`), `mongo` and `bitnamilegacy/minio`. `idcp-ray` is one image for the Ray head and the Ray workers.

## A6. Set the keys

Write the file `.env` with the version of the images and three new secret values:

```bash
cat > .env <<EOF
IDCP_VERSION=$(cat /opt/idcp-kit/VERSION)
IDFP_SECRET_KEY=$(openssl rand -base64 32)
IDFP_JWT_SECRET=$(openssl rand -base64 32)
IDFP_WORKER_TOKEN=$(openssl rand -base64 32)
IDFP_TIMEZONE=UTC
IDFP_RAY_DASHBOARD_PUBLIC=http://$(hostname -f):8266
EOF
chmod 600 .env
```

| Line | What it is for |
|---|---|
| `IDCP_VERSION` | which images to run: the ones the kit brought, for example `idcp-api:1.1.0`. Without this line Docker runs the images with the tag `dev`: the image files carry that tag too, for the same images |
| `IDFP_SECRET_KEY` | the master key that encrypts passwords stored in IDCP. **Keep a copy somewhere safe, apart from backups:** without it, stored passwords cannot be read |
| `IDFP_JWT_SECRET` | signs the sign-in tokens |
| `IDFP_WORKER_TOKEN` | lets the Ray workers talk to the API |
| `IDFP_TIMEZONE` | schedules run at this UTC offset: `UTC`, or for example `+09:00` |
| `IDFP_RAY_DASHBOARD_PUBLIC` | the Ray dashboard's address as people's browsers reach it. Check that the name in the file is one they can open |

Optional lines: `IDFP_WEB_PORT=8088` (the web app on another port than 80), `IDFP_SEARCH_HEAP=2g` (Java memory of the search node: 2g to 4g on a real server), `IDFP_HOT_DIR=/data/idcp-hot` (the hot tier in another folder), `IDFP_WORKER_CPUS=8` (how many steps one Ray worker runs at once; default 4).

## A7. Start IDCP

**Production** (everything inside the containers; the usual choice on a server):

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=2
```

The first start runs the **seed**, which installs the storage backends, the demo data, the operators, the flows and the accounts (1 to 3 minutes):

```bash
docker compose logs -f seed
```

Wait until the last line is **`seed complete`**, then press **Ctrl+C**.

**Check:**

```bash
docker compose ps
curl -s http://localhost:8080/api/health
curl -sI http://localhost/ | head -1
```

`idcp-api`, `idcp-web`, `idcp-mongo`, `idcp-minio-cold`, `idcp-minio-warm`, `idcp-ray-head`, two `idcp-ray-worker` and `idcp-search` are **running**. The health line shows `"status":"ok","db":"connected"`, and the last command prints `HTTP/1.1 200 OK`.

## A8. Sign in and check

1. On your own computer, open `http://<the server's name or address>`.
2. Sign in with User ID **`admin`** and password **`admin1234`**, then change the password: the round initial at the top right → **Account → Password**. Disable the demo accounts `engineer` and `viewer` under **Admin → Users**.
3. Check that the platform works:
   1. **Dashboard → Ray workers**: *reachable*, **2 workers**.
   2. **Storage**: cold, warm and hot are **up**.
   3. **Flows → example-db-to-db → Run → Run**: ends **succeeded**.
   4. **Flows → pdf-ocr → Run → Run**: ends **succeeded**.
   5. **Search → Contents**, type `firmware`: results from the example dataset `cold/tables/tickets-orc` (ORC files); `titanium` finds rows of `cold/tables/products-parquet` (Parquet files). Their first indexing runs a minute or two after the first start.

## A9. After a reboot

Nothing to do: Docker starts at boot (step A2), and every IDCP container is set to start again with it.

**Check after a reboot:** `docker compose ps` in `/opt/idcp/IDCP`.

## A10. Develop on CentOS

Development needs the **development kit** (`idcp-devkit-<version>.tar`): it has the development images (tag `dev`, with the web app's dev server) and the source with its history. One command sets it up: [offline-development.md](offline-development.md). What it does, by hand, after loading the development kit's images and with **no** `IDCP_VERSION` line in `.env`:

Development mode reads the code from `/opt/idcp/IDCP`, so a change is used after a restart of that part:

```bash
docker compose stop
docker compose up -d --no-build --scale ray-worker=2
docker compose --profile ui up -d --no-build web-dev        # the web app's dev server on port 5280
sudo firewall-cmd --add-port=5280/tcp                        # to open it from your own computer
```

SELinux does not let containers read a folder under `/opt` unless it is marked for them. Mark the project once:

```bash
sudo chcon -R -t container_file_t /opt/idcp/IDCP
```

| You changed | Do this |
|---|---|
| a file in `frontend/src/` | nothing: the page reloads by itself |
| a file in `server/src/` | `docker compose restart api` |
| a file in `runtime/` | `docker compose restart ray-head ray-worker api` |

To go back to production with your changes inside the images: [docker.md](docker.md), *Update the code without internet*.

## A11. Everyday use

| You want to | Command (in `/opt/idcp/IDCP`) |
|---|---|
| stop IDCP (keeps all data) | `docker compose stop` |
| start it again | the command of step A7 |
| see what is running | `docker compose ps` |
| see the server's log | `docker compose logs -f api` |
| more or fewer workers | the command of step A7 with `--scale ray-worker=4` |

More commands, moving data from another machine, backups: [docker.md](docker.md).

## A12. Problems

| Problem | What to do |
|---|---|
| `dnf` says *conflicting requests* or names `podman`/`runc` | step A2.1 was skipped |
| `dnf` says *Failed to download metadata for repo* | `$BUNDLE_REPO` is missing from the command (or not set in this terminal): see *Before part A or B*, step 3 |
| `dnf` says *nothing provides* a package | the kit lacks it: tell the person who made the kit the package's name; it goes into `tools/offline/linux-rpms.sh` |
| `docker: permission denied ... docker.sock` | log out and in again after step A2.3 |
| `idcp-search` keeps restarting; its log says *max virtual memory areas ... too low* | step A3.1 |
| a container's log says *Permission denied* for `/data/hot` | `chmod -R a+rwX data/hot` (step A4) |
| in development mode the API's log says *Permission denied* reading `/app/server/src` | the `chcon` command of step A10 |
| the page does not open from another computer | the firewall: step A3.2; `sudo firewall-cmd --list-ports` shows what is open |
| *required variable IDFP_JWT_SECRET is missing* | the `.env` file of step A6 is missing or you are in another folder |
| compose tries to *pull* or *build* an image | that image is not loaded: step A5 |

---

# Part B: CentOS without Docker

Every part is installed as a normal program under `/opt/idcp`, runs as the user `idcp`, and is started by **systemd**.

| What | Where |
|---|---|
| programs (Node.js, Python, MongoDB, MinIO, Elasticsearch) | `/opt/idcp/programs` |
| the project (API, runtime, web app's source) | `/opt/idcp/IDCP` |
| all data | `/var/lib/idcp` |
| settings and keys | `/etc/idcp/idcp.env` |
| the built web app | `/usr/share/nginx/idcp` |

**What you will have at the end:** the web app at `http://<the server>` (port 80), with six IDCP services and nginx, all starting at boot.

**Time needed:** about 1.5 hours.

## B1. Install the system packages

```bash
sudo dnf $BUNDLE_REPO install -y nginx tar xz unzip policycoreutils-python-utils
```

**Check:** `nginx -v` prints a version.

## B2. Make the user and the folders

```bash
sudo useradd --system --home-dir /var/lib/idcp --shell /sbin/nologin idcp
sudo mkdir -p /opt/idcp/programs /etc/idcp
sudo mkdir -p /var/lib/idcp/{mongo,cold,warm,hot,search,ray}
```

## B3. Unpack the programs

```bash
cd /opt/idcp/programs
B=/opt/idcp-kit/installers/linux
sudo tar -xf $B/node-v*-linux-x64.tar.xz              && sudo mv node-v*-linux-x64 node
sudo tar -xf $B/cpython-3.12.*-install_only.tar.gz    # makes the folder python
sudo tar -xf $B/mongodb-linux-*.tgz                   && sudo mv mongodb-linux-* mongodb
sudo tar -xf $B/mongosh-*-linux-x64.tgz               && sudo mv mongosh-*-linux-x64 mongosh
sudo tar -xf $B/elasticsearch-*-linux-x86_64.tar.gz   && sudo mv elasticsearch-[0-9]* elasticsearch
sudo mkdir -p minio/bin && sudo cp $B/minio $B/mc minio/bin/ && sudo chmod +x minio/bin/*
```

**Check:**

```bash
/opt/idcp/programs/node/bin/node --version
/opt/idcp/programs/python/bin/python3 --version      # Python 3.12.x
/opt/idcp/programs/mongodb/bin/mongod --version | head -1
/opt/idcp/programs/minio/bin/minio --version | head -1
```

## B4. Set up the search node

```bash
ES=/opt/idcp/programs/elasticsearch
sudo $ES/bin/elasticsearch-plugin install --batch file://$(ls /opt/idcp-kit/installers/linux/analysis-icu-*.zip)
sudo tee -a $ES/config/elasticsearch.yml >/dev/null <<'EOF'

# IDCP
discovery.type: single-node
xpack.security.enabled: false
xpack.ml.enabled: false
network.host: 127.0.0.1
http.port: 9201
path.data: /var/lib/idcp/search
EOF
printf -- "-Xms1g\n-Xmx1g\n" | sudo tee $ES/config/jvm.options.d/heap.options >/dev/null
echo "vm.max_map_count=262144" | sudo tee /etc/sysctl.d/99-idcp.conf
sudo sysctl --system
```

`-Xms1g -Xmx1g` is the search node's Java memory: 1g is enough to try IDCP, use 2g to 4g on a real server (the machine needs about twice that free).

**Check:** the plugin command ends with `Installed analysis-icu`.

## B5. Copy the project and install its libraries

1. The project:

   ```bash
   sudo cp -r /opt/idcp-kit/app /opt/idcp/IDCP
   cd /opt/idcp/IDCP
   sudo chown -R $USER: /opt/idcp/IDCP
   export PATH=/opt/idcp/programs/node/bin:$PATH
   ```

2. The Python packages, with Ray. `--no-index` makes pip use only the kit:

   ```bash
   W=/opt/idcp-kit/wheels
   /opt/idcp/programs/python/bin/python3 -m venv runtime/.venv
   runtime/.venv/bin/pip install --no-index --find-links $W/linux -r $W/requirements-base.txt "ray[default]==2.49.2"
   ```

   Then the optional ones (more data sources and the text operators); one that cannot be installed is skipped:

   ```bash
   while read -r p; do
     [ -n "$p" ] && { runtime/.venv/bin/pip install --no-index --find-links $W/linux "$p" || echo "skipped: $p"; }
   done < $W/requirements-optional.txt
   ```

3. The npm packages of the server and the web app, then build the web app. `--offline` makes npm use only the kit:

   ```bash
   (cd server   && npm ci --omit=dev --offline --cache /opt/idcp-kit/npm-cache)
   (cd frontend && npm ci --offline --cache /opt/idcp-kit/npm-cache && npm run build)
   ```

**Check:**

```bash
runtime/.venv/bin/ray --version          # ray, version 2.49.2
ls frontend/dist/index.html
```

## B6. Put the web app behind nginx

```bash
sudo mkdir -p /usr/share/nginx/idcp
sudo cp -r frontend/dist/. /usr/share/nginx/idcp/
sudo cp /etc/nginx/nginx.conf /etc/nginx/nginx.conf.original
sudo cp deploy/systemd/nginx.conf /etc/nginx/nginx.conf
sudo restorecon -R /usr/share/nginx /etc/nginx
sudo setsebool -P httpd_can_network_connect 1        # lets nginx pass /api on to the API
sudo nginx -t
sudo systemctl enable --now nginx
sudo firewall-cmd --permanent --add-port=80/tcp
sudo firewall-cmd --permanent --add-port=8265/tcp    # the Ray dashboard (optional)
sudo firewall-cmd --reload
```

IDCP's `nginx.conf` replaces the whole file, because CentOS 8's own file has a server on port 80 that would answer in IDCP's place. The original stays as `nginx.conf.original`.

**Check:** `sudo nginx -t` says *syntax is ok* and *test is successful*, and `curl -sI http://localhost/ | head -1` prints `HTTP/1.1 200 OK`.

## B7. Write the settings and the keys

```bash
sudo cp deploy/systemd/idcp.env.example /etc/idcp/idcp.env
for k in IDFP_SECRET_KEY IDFP_JWT_SECRET IDFP_WORKER_TOKEN; do
  sudo sed -i "s|^$k=.*|$k=$(openssl rand -base64 32)|" /etc/idcp/idcp.env
done
sudo sed -i "s|^IDFP_RAY_DASHBOARD_PUBLIC=.*|IDFP_RAY_DASHBOARD_PUBLIC=http://$(hostname -f):8265|" /etc/idcp/idcp.env
sudo chown idcp: /etc/idcp/idcp.env && sudo chmod 600 /etc/idcp/idcp.env
```

`IDFP_SECRET_KEY` is the master key that encrypts passwords stored in IDCP. **Keep a copy somewhere safe, apart from backups** (`sudo grep IDFP_SECRET_KEY /etc/idcp/idcp.env`): without it, stored passwords cannot be read.

The other lines of the file are explained in the file itself. Change `IDFP_TIMEZONE` if schedules should run at another UTC offset.

## B8. Start the services

1. Give everything to the `idcp` user, and let SELinux label the new files:

   ```bash
   sudo chown -R idcp: /opt/idcp /var/lib/idcp
   sudo restorecon -R /opt/idcp /var/lib/idcp
   ```

2. Install the services and start the data services and Ray:

   ```bash
   sudo cp /opt/idcp/IDCP/deploy/systemd/idcp-*.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now idcp-mongo idcp-minio-cold idcp-minio-warm idcp-search idcp-ray
   ```

3. Make the two storage buckets (once):

   ```bash
   MC=/opt/idcp/programs/minio/bin/mc
   $MC alias set cold http://127.0.0.1:9300 idfp-cold idfp-cold-secret && $MC mb --ignore-existing cold/cold
   $MC alias set warm http://127.0.0.1:9310 idfp-warm idfp-warm-secret && $MC mb --ignore-existing warm/warm
   ```

4. Start the API, then run the seed (once). The seed installs the storage backends, the demo data, the operators, the flows and the accounts:

   ```bash
   sudo systemctl enable --now idcp-api
   cd /opt/idcp/IDCP/server
   sudo -u idcp bash -c 'set -a; . /etc/idcp/idcp.env; set +a; /opt/idcp/programs/node/bin/node src/scripts/seed.js'
   ```

**Check:**

```bash
systemctl --no-pager --type=service | grep idcp     # six lines, all "active running"
curl -s http://localhost:8000/api/health            # "status":"ok","db":"connected"
curl -s http://localhost:9201 | head -5             # the search node answers
```

The seed's last line is `seed complete`.

## B9. Sign in and check

1. On your own computer, open `http://<the server's name or address>`.
2. Sign in with **`admin`** / **`admin1234`**, then change the password: the round initial at the top right → **Account → Password**. Disable the demo accounts `engineer` and `viewer` under **Admin → Users**.
3. **Dashboard → Ray workers**: *reachable*, 1 node. **Storage**: cold, warm and hot are **up**.
4. **Flows → example-db-to-db → Run → Run** and **Flows → pdf-ocr → Run → Run**: both end **succeeded**.
5. **Search → Contents**, type `firmware`: results from the example dataset `cold/tables/tickets-orc` (ORC files); `titanium` finds rows of `cold/tables/products-parquet` (Parquet files). Their first indexing runs a minute or two after the first start.

## B10. Everyday use

| You want to | Command |
|---|---|
| see the state of a part | `systemctl status idcp-api` (also `idcp-mongo`, `idcp-minio-cold`, `idcp-minio-warm`, `idcp-search`, `idcp-ray`, `nginx`) |
| see a part's log | `sudo journalctl -u idcp-api -f` |
| stop IDCP (keeps all data) | `sudo systemctl stop idcp-api idcp-ray idcp-search idcp-minio-cold idcp-minio-warm idcp-mongo` |
| start it again | the same with `start` (after a reboot they start by themselves) |
| use a change in `server/src/` | `sudo systemctl restart idcp-api` |
| use a change in `runtime/` | `sudo systemctl restart idcp-ray idcp-api` |
| use a change in `frontend/src/` | `cd /opt/idcp/IDCP/frontend && npm run build && sudo cp -r dist/. /usr/share/nginx/idcp/` |

**More workers on other machines.** On each extra machine do steps B1, B2, B5.1 and B5.2, then start a worker in place of the head: copy `idcp-ray.service` and replace its `ExecStart` line by

```
ExecStart=/opt/idcp/IDCP/runtime/.venv/bin/ray start --address=<the first server's address>:6379 --block
```

Three more things are needed then: the machines must reach each other on every port (put them in one trusted firewall zone); the hot folder `/var/lib/idcp/hot` must be the **same shared folder** on all of them (an NFS mount, for example); and in the web app under **Storage**, the cold and warm backends must use the first server's address in place of `127.0.0.1`.

## B11. Problems

| Problem | What to do |
|---|---|
| a service is *failed* | `sudo journalctl -u <its name> -n 50 --no-pager` shows why |
| `idcp-search` fails with *max virtual memory areas ... too low* | the `sysctl` lines of step B4 |
| a service fails with *Permission denied* right after start | step B8.1 again (owner and SELinux labels) |
| `idcp-mongo` fails with a missing library (`libcrypto`, `libcurl`) | `sudo dnf $BUNDLE_REPO install -y openssl-libs libcurl` |
| `python3 -m venv` fails, or `pip` says the wheel *is not a supported wheel on this platform* | the kit was made for another Linux: make it for CentOS 8 (the default) |
| the page opens but every action says it cannot reach the server | `sudo setsebool -P httpd_can_network_connect 1` (step B6); check `curl -s http://localhost:8000/api/health` |
| the seed keeps printing *waiting for services: object stores not ready* | MinIO is not running or the buckets are missing: step B8.3 |
| runs stay *queued* | Ray is not running: `systemctl status idcp-ray`; the Ray dashboard is at `http://<the server>:8265` |
| `pip` says *No matching distribution found* | that package has no wheel in the kit: see *Not in this kit* in the kit's `README.md`. If it is an optional one, leave it out |
