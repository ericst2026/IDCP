# Storage
<!-- section: connections -->

A **storage backend** is a place where IDCP keeps **files**: the raw files flows read, the work files of every run, and
the results flows publish. Each backend has a **name** (used everywhere in flows: `cold`, `warm`, `hot`, `fast-3fs`…)
and is one of two kinds:

| Kind | What it is | Examples |
|---|---|---|
| **S3-compatible object storage** | a bucket reached over the network | MinIO, Ceph RGW, AWS S3, Wasabi, R2 … |
| **Shared folder** (POSIX) | a folder mounted on the machines | local disk, NFS, BeeGFS, 3FS, Lustre, an SMB mount |

Storage backends are IDCP's **own** file areas. Outside systems your flows read from or write to (a partner's SFTP
server, a database, a bucket of another team) are registered as [data sources](/docs/data-sources) instead.

Each backend also has a tier label: **cold** (raw archive), **warm** (run work areas), **hot** (published results).
Register as many backends as you need; steps pick them by name (e.g. `list_files` with `backend: cold`).

## Tiers: cold, warm, hot

| Tier | Meant for | Typical backend |
|---|---|---|
| **cold** | raw archive: the original files flows read from | large, cheap object storage |
| **warm** | run work areas: every step's intermediate results | fast storage every Ray worker reaches |
| **hot** | published results other flows and people use | storage people and other systems read |

The tier is a **label**: it groups and colours backends on the Storage page and tells people what a backend is for. It
does not change how files are stored. What matters in flows is the backend's **name**, and the platform's defaults
use these names:

| Default | Backend name |
|---|---|
| where runs write their work files (work storage) | **Admin → Settings → Default work storage** (`warm`, or the server's `IDFP_RUN_ROOT_BACKEND`, until an admin changes it) |
| `list_files` reads from | `cold` |
| `publish_files` writes to | `hot` |

So a fresh installation usually has three backends named `cold`, `warm` and `hot`. You can add more, with any name.

## Adding or editing a backend

Admins only: **Storage → Add backend**, choose the kind, fill in the form, **Save**.

| Field | Kind | Meaning |
|---|---|---|
| **Name** | both | how flows refer to it. Any language, at most 200 characters, no `/`. It cannot be changed later |
| **Description** | both | free text shown under the name |
| **Tier** | both | cold, warm or hot (a new S3 backend starts as cold, a new folder as hot) |
| **Endpoint URL** | S3 | the server, e.g. `http://minio:9000`; empty for AWS S3 |
| **Bucket** | S3 | the bucket (required) |
| **Region** | S3 | the bucket's region, when the service needs one |
| **Access key ID** / **Secret access key** | S3 | the credentials |
| **Mount path** | folder | the folder, e.g. `/data/hot` (required, an absolute path starting with `/`). It must be the **same path on the API host and every Ray node** |

To change a backend, use the edit (pencil) icon on its row. **Check saved settings** in the form tests the saved
settings (save first, then check). The bin icon removes a backend from IDCP (its files stay where they are); it is
refused while the backend is the default work storage or the backup destination, while a flow writes its runs there or
has a step that reads or writes it (the details panel's **Used for** lists them), and for the only backend.

Every backend must be reachable from the **API host** (for browsing, uploads and checks) and from **every Ray worker**
(for runs). A folder that is mounted only on the API host works on the Storage page but fails in runs.

Ray workers usually run as another user than the API. Folders and files that IDCP itself makes in a folder backend
(the backend's own folder at its first check, **New folder**, uploads) get the same access as the folder they are made
in, so give the backend's parent folder access for the workers' user (for example the same owner, or writable by
everyone) and the workers can write there too.

## Storage on another server

Storage does not have to be on the machine IDCP runs on. How to connect it depends on the kind.

**S3-compatible object storage (MinIO, Ceph RGW …) on another server** needs no preparation: add an S3 backend with
the server's address as **Endpoint URL**, e.g. `http://10.0.0.30:9000` (the S3 API port, not the web console's).
Do not write `localhost`: inside IDCP's containers that is the container itself. The API and every Ray worker must
reach that address (open the port in firewalls).

**A shared file system (3FS, BeeGFS, NFS, Lustre, an SMB share …) on another server** is used as a **shared
folder**. IDCP does not connect to the file system itself: the operating system mounts it, and IDCP uses the mounted
folder. So there are three steps: mount it on the machines, pass the folder into IDCP's containers, add the backend.

### How it works: the `hot` backend is already an example

A fresh installation's `hot` backend is a shared folder. Its files are in the folder `data/hot` next to
`docker-compose.yml`, and `docker-compose.yml` passes that folder into the API and every Ray container as `/data/hot`:

```
on the machine                     inside the containers (idcp-api, ray-head, every ray-worker)
<IDCP folder>/data/hot     ──►     /data/hot           ◄── the hot backend's Mount path
```

A shared file system on another server works the same way. Only the left side changes: the folder is where that
file system is mounted, and its files live on the other server.

```
3FS / NFS server  ── network ──►  /mnt/3fs on each machine  ──►  /mnt/shared in the containers  ◄── Mount path
```

### Step by step (Docker)

The example: an NFS server `10.0.0.20` shares the folder `/export/idcp`. For 3FS, BeeGFS or Lustre only step 1
differs: mount it with that file system's own client, as its documentation says.

**1. Mount the file system on every machine** that runs IDCP or a Ray worker, at the **same path** on each, e.g.
`/mnt/3fs`. On Linux, for NFS:

```
sudo mkdir -p /mnt/3fs
sudo mount -t nfs 10.0.0.20:/export/idcp /mnt/3fs
# so that it is mounted again after a restart, add this line to /etc/fstab:
# 10.0.0.20:/export/idcp  /mnt/3fs  nfs  defaults,_netdev  0 0
ls /mnt/3fs        # check: you see the files of the other server
```

On a Windows PC with Docker Desktop, map the share to a drive letter or a folder and use that path instead
(e.g. `D:/shared`).

**2. Pass the folder into IDCP's containers.** IDCP comes with the file `docker-compose.shared-fs.yml` for this.
In `.env` (next to `docker-compose.yml`) set:

```
IDCP_SHARED_FS_HOST_PATH=/mnt/3fs      # the folder on the machine (step 1)
IDCP_SHARED_FS_PATH=/mnt/shared        # where IDCP sees it (optional; /mnt/shared when not set)
```

Then start IDCP with that file added to your usual start command, for example:

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.shared-fs.yml up -d --no-build --scale ray-worker=2
```

Check that every container sees the files:

```
docker exec idcp-api ls /mnt/shared
docker exec idcp-ray-head ls /mnt/shared
docker exec idcp-ray-worker-1 ls /mnt/shared
```

This file reaches only the containers that `docker compose` starts on this machine. Ray machines started with
`docker run` (the Ray cluster install guide) need the folder too: add `-v /mnt/3fs:/mnt/shared` to their `docker run`,
the same two paths as above, then check with `docker exec ray-head ls /mnt/shared` on each of them.

Keep the `-f docker-compose.shared-fs.yml` in every later start command (or add it to `COMPOSE_FILE` in `.env`;
see the Docker install guide), or the containers start without the folder.

**3. Add the backend.** **Storage → Add backend → Shared folder**:

| Field | Example |
|---|---|
| Name | `shared-fs` (any name; flows use it) |
| Tier | the use you have in mind: **hot** for published results, **warm** as a work storage, **cold** for raw files |
| Mount path | `/mnt/shared` (the `IDCP_SHARED_FS_PATH` of step 2, not the machine's `/mnt/3fs`) |

**Save**, then **Check saved settings**: it should say *up*.

**4. Use it.** For example, a flow whose `list_files` step has `backend: shared-fs` reads the files there, and with
**Flow settings → Work storage** `shared-fs` the runs write their files there too. Try it with a small flow first:
if the run succeeds, the Ray workers read and write the shared file system as well.

**On Kubernetes**, make a PersistentVolume for the file system (NFS has one built in; 3FS and BeeGFS have CSI
drivers), a PersistentVolumeClaim, and mount the claim at the same path in the API, Ray head and Ray worker pods,
like the `idcp-hot` claim in `deploy/k8s/api.yaml` and `deploy/k8s/ray.yaml`. **Without containers**, step 1 is
enough: use the machine's mount path (`/mnt/3fs`) as the Mount path.

**If something is wrong**

| What you see | Why | What to do |
|---|---|---|
| `docker compose` says *set IDCP_SHARED_FS_HOST_PATH* | step 2's setting is missing | add it to `.env` |
| *Check* says *down*, or `ls /mnt/shared` in the container is empty | the file system is not mounted on that machine, or was mounted after the containers started | mount it (step 1), then restart the containers |
| *Check* is *up* but runs fail with *No such file* or *Permission denied* | a worker machine does not have the mount, or the workers' user may not write there | mount it on every worker machine; give the folder write access for the workers' user (see the note on users above) |
| files written by runs are owned by an unknown user on the server | Ray workers run as user `ray` (uid 1000) | allow uid 1000 on the file server, or map it in the export's settings |

## Secrets

The **Secret access key** is a secret:

- it is never sent back to the browser: the form shows `••••`. Leave it as it is to keep the saved key, or type a new
  one to replace it;
- admins can press **Show** to see it; every look is recorded in the Audit log (`storage.reveal`);
- it is stored encrypted when the server has a master key (`IDFP_SECRET_KEY`); see [Settings → Stored secrets](/docs/settings#stored-secrets-the-master-key).

The access key ID, endpoint and bucket are not secret and are shown to everyone.

## The Storage page

The page groups backends by tier (each tier has its own colour) and shows, for each:

| Column | Shows |
|---|---|
| **Name** | name and description |
| **Kind** | S3-compatible object storage or Shared folder |
| **Location** | endpoint and bucket, or the mount path |
| **Health** | *up* or *down* at the last check, with its latency |
| **Latency 24 h** | a small line of the last 24 hours of checks; red marks show when it was down. Hover for the number of checks, median and max latency |
| **Usage** | space used and number of files; for a folder backend also the disk's free space |

**Health checks.** Every backend is checked every 5 minutes by default: an S3 backend lists one object of its bucket;
a folder backend creates its folder if it is missing, then lists it. Each check is kept for a week. When a backend goes
down or comes back up, the admins are notified (`storage.down`, `storage.up`). The **Check** icon on a row checks it
now.

**Usage.** Each backend is measured in the background every 6 hours by default: total size, number of files, and the
biggest top-level folders. A measurement stops counting at one million files; the size then shows a **+** (for example
`12 TB+`), meaning the real size is at least that. Admins change both intervals in **Admin → Settings → Runs &
storage → Storage checks**.

## A backend's details

Click a backend's row for its details:

- **Settings** and **Health** (with the time of the last check and its error, if any);
- **Used for**: whether it is the platform's default work area, which flows write their runs there (work storage),
  and which flows have steps reading or writing it (`list_files`, `publish_files` with `backend:` this name);
- **Space**: for a folder backend, the disk's used, total and free space (a bar turns orange above 75 % and red above
  90 %); the **run files** stored on it, per flow, with each flow's largest run (useful to decide which run files to
  delete; see [Runs](/docs/runs));
- **Everything stored here**: total size and files by top-level folder, from the last measurement. **Measure now** /
  **Measure again** (admins) measures it at once; on a big backend this can take a while.
- **Found folders**: what the last **scan** found: the folders of the first two levels, with their files and, for
  CSV, JSON Lines and Parquet files, their columns. Run folders (`runs/`) and the backup folder are left out. A found
  folder is not a dataset yet: **Add as dataset** makes it one. Scans, their schedule and their settings work as for
  data sources (see *Tables: what a scan finds* in [Data sources](/docs/data-sources)).

## Work storage

**Work storage** is where a flow's runs write their step outputs (`runs/<run id>/`). The platform default is set in
**Admin → Settings → Default work storage** (`warm`, or the server's `IDFP_RUN_ROOT_BACKEND`, until an admin changes
it); the **Storage** page marks that backend. A flow can choose another backend in **Flow settings** (e.g. a fast 3FS backend for big jobs).
Every Ray worker must reach that backend. Run files are what [exported datasets](/docs/datasets) point to, so keep the
work storage reliable.

### Browsing and uploading files

**Browse** (the folder icon on a backend) shows one folder level at a time: click a folder to open it, **Up** to go back,
the download icon to get a file. It lists up to 5,000 entries of a folder; a note says when there are more. Search
and the *Type* filter (folders, files) work inside the folder. Everyone can browse and download.

**Upload files from your computer** (engineers and admins) into the folder you are browsing:

1. Open the backend with **Browse** and go to the folder that should receive the files (or create it with **New folder**).
2. Either **drag and drop** files or whole folders onto the window, or use the toolbar: **Upload files** (pick one or more files) or **Upload a folder** (a whole folder with its sub-folders; their structure is kept).
3. A bar shows the progress, file by file. When a file with the same name already exists, you are asked whether to **Replace** it.

Then a flow reads the folder as usual, for example a `list_files` step with `backend: cold` and `prefix:` the folder.

**Example:** to process 300 new contracts, browse `cold`, create the folder `contracts/2026-batch`, drop the 300 PDFs on
the window, then run a flow whose `list_files` step has `backend: cold`, `prefix: contracts/2026-batch`,
`include: ["**/*.pdf"]`.

- Files are sent straight to the backend, so large files are fine. The size limit per file is set by an admin in **Admin → Settings → Runs & storage → Upload limit** (2 GB by default; S3 storage accepts up to 5 GB per file).
- Files are uploaded one after another. If one fails, the upload stops there and the error is shown; the files before it are already stored.
- **New folder** creates a folder inside the current one. On S3 storage a folder exists only once it holds a file, so upload into it right away.
- **Delete** (the bin icon on a file) is for admins and asks first. Flows that read a deleted file will no longer find it. It cannot be undone.
- **Add to datasets** adds the folder you are in to the catalog (see [Datasets](/docs/datasets)).
- Every upload, deletion and new folder is recorded in the Audit log (`storage.upload`, `storage.file_delete`, `storage.folder_create`).

## Who can do what

| Action | Who |
|---|---|
| see the Storage page, details, browse, download, **Check** | everyone |
| upload files, create folders | engineers and admins |
| delete files, **Measure now**, add or edit a backend, **Show** a secret | admins |
