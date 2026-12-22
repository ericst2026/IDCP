# Ray on other machines (with the Docker images), step by step

This guide sets up a **Ray cluster on machines of their own**, for example a few servers with GPUs for a test, using
IDCP's two Ray images. It is written for people who have not installed Ray or Docker before: every step says what to
type, what you should see, and what to do when it is different.

You need nothing of IDCP on these machines except the two image files. At the end (step 9) you can connect the
cluster to an IDCP server, or keep it alone for tests.

Contents:

1. [What you need](#1-what-you-need)
2. [Install Docker](#2-install-docker-on-every-machine)
3. [GPU machines only: the NVIDIA driver and the NVIDIA Container Toolkit](#3-gpu-machines-only-the-nvidia-driver-and-the-nvidia-container-toolkit)
4. [Load the images](#4-load-the-images)
5. [Open the network between the machines](#5-open-the-network-between-the-machines)
6. [Start the head](#6-start-the-head)
7. [Start the workers](#7-start-the-workers)
8. [Check the cluster (and a GPU test)](#8-check-the-cluster-and-a-gpu-test)
9. [Connect it to IDCP (optional)](#9-connect-it-to-idcp-optional)
10. [Everyday commands](#10-everyday-commands)
11. [Problems](#11-problems)

## How a Ray cluster looks

```
          ┌──────────────────────────┐
          │ head        10.0.0.20    │  coordinates; the dashboard (port 8265); runs no work itself
          └────────────┬─────────────┘
         ┌─────────────┴──────────────┐
┌────────┴─────────┐        ┌─────────┴────────┐
│ worker 10.0.0.21 │        │ worker 10.0.0.22 │  do the work: CPU steps, and GPU steps on GPU machines
└──────────────────┘        └──────────────────┘
```

- **One head**: it keeps track of the cluster. Workers join it.
- **Workers**: one per machine. Each says how many CPUs (and GPUs) it offers.
- IDCP has one image for each role: `idcp-ray-head` and `idcp-ray-worker`. Both hold the same Ray (2.49.2), the same
  Python (3.12) and the same libraries; only the command they start with differs.

The addresses `10.0.0.20`, `10.0.0.21`, `10.0.0.22` are examples: use your machines' addresses everywhere below. The
commands are for **Ubuntu** (22.04 or 24.04); for CentOS see the notes in step 2.

## 1. What you need

| What | Where to get it |
|---|---|
| 2 or more machines with Ubuntu, 64-bit (x86_64), that can reach each other on the network | — |
| on each: a user that may use `sudo`, and 30 GB free disk | — |
| `idcp-ray-head-1.0.0.tar` and its `.sha256` file (for the head machine) | the release folder: `images/` |
| `idcp-ray-worker-1.0.0.tar` and its `.sha256` file (for each worker machine) | the release folder: `images/` |
| GPU machines: an NVIDIA GPU | — |

**Find a machine's address**: `hostname -I` prints it (the first number, e.g. `10.0.0.21`). Write down the address of
every machine; you need them in steps 5 to 9.

**Check that the machines reach each other**: on the head, `ping -c 2 10.0.0.21` must print `2 received`.

## 2. Install Docker (on every machine)

Docker runs the images. Check first whether it is there: `docker --version`. If it prints a version, go to the end of
this step (*let your user run Docker*).

**With internet** (the simplest):

```bash
sudo apt-get update
sudo apt-get install -y docker.io
sudo systemctl enable --now docker
```

**Without internet**: on a PC with internet, download these five files from
`https://download.docker.com/linux/ubuntu/dists/<your Ubuntu name>/pool/stable/amd64/` (the Ubuntu name is what
`lsb_release -cs` prints, e.g. `jammy` or `noble`; take the newest version of each):
`containerd.io_*.deb`, `docker-ce_*.deb`, `docker-ce-cli_*.deb`, `docker-buildx-plugin_*.deb`,
`docker-compose-plugin_*.deb`. Copy them to the machine (e.g. on a USB stick), then in their folder:

```bash
sudo dpkg -i ./*.deb
sudo systemctl enable --now docker
```

**Let your user run Docker** without typing `sudo` each time:

```bash
sudo usermod -aG docker $USER
```

Then **log out and in again** (or reboot).

**Check:** `docker run --rm hello-world` prints *Hello from Docker!* (needs internet; offline, `docker info` printing
*Server Version* is enough).

(CentOS / Rocky / RHEL: `sudo dnf install -y docker-ce docker-ce-cli containerd.io` from Docker's repository, or the
`.rpm` files of the IDCP release kit; see [centos.md](centos.md), part A.)

## 3. GPU machines only: the NVIDIA driver and the NVIDIA Container Toolkit

Skip this step on machines without a GPU, and on the head (it runs no work).

A container can use the GPU only when two things are on the machine itself: the **NVIDIA driver**, and the **NVIDIA
Container Toolkit**, which hands the GPU to containers. The images do not need to contain anything for this.

**3.1 The driver.** Check: `nvidia-smi` prints a table with your GPU(s) and a *Driver Version*. If the command is
missing:

```bash
sudo ubuntu-drivers install        # installs the recommended driver (needs internet or a local mirror)
sudo reboot
```

After the reboot, `nvidia-smi` must show the GPU(s).

**3.2 The NVIDIA Container Toolkit** (with internet):

```bash
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt-get update
sudo apt-get install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker     # tells Docker about it
sudo systemctl restart docker
```

(Without internet: download the toolkit's `.deb` files on a PC with internet from the same repository —
`nvidia-container-toolkit`, `nvidia-container-toolkit-base`, `libnvidia-container1`, `libnvidia-container-tools` — and
install them with `sudo dpkg -i ./*.deb`, then the last two commands.)

**Check** (after step 4, when the image is loaded):

```bash
docker run --rm --gpus all idcp-ray-worker:1.0.0 nvidia-smi
```

It must print the same GPU table as on the machine. If it says *could not select device driver*, the toolkit is
missing or Docker was not restarted.

## 4. Load the images

Copy the image files to the machines: the head image to the head, the worker image to every worker. With `scp`, from
the machine that has the files:

```bash
scp idcp-ray-head-1.0.0.tar idcp-ray-head-1.0.0.tar.sha256 user@10.0.0.20:~/
scp idcp-ray-worker-1.0.0.tar idcp-ray-worker-1.0.0.tar.sha256 user@10.0.0.21:~/
```

On each machine, in the folder with the files:

```bash
sha256sum -c idcp-ray-worker-1.0.0.tar.sha256     # must print: OK   (a damaged copy prints FAILED: copy it again)
docker load -i idcp-ray-worker-1.0.0.tar          # prints: Loaded image: idcp-ray-worker:1.0.0
```

(on the head the same with `idcp-ray-head-1.0.0.tar`).

**Check:** `docker images | grep idcp-ray` lists the image with the tag `1.0.0`.

## 5. Open the network between the machines

Ray's machines talk to each other on many ports: 6379 (joining the head), 8265 (dashboard and job submission) and
ports Ray chooses itself. The simple and safe rule: **allow everything between the cluster's machines**, nothing from
elsewhere. On **every** machine (replace the address range with your network's, and add the IDCP server's address if
you do step 9):

```bash
sudo ufw allow from 10.0.0.0/24
sudo ufw status            # shows the rule (if it says "inactive", the firewall is off and nothing blocks anyway)
```

To open the dashboard from your PC, allow it on the head too: `sudo ufw allow from <your PC's address> to any port 8265`.

## 6. Start the head

On the head machine (10.0.0.20). Make the shared folder first (step 9 explains it; for a test alone it can stay empty):

```bash
sudo mkdir -p /data/hot && sudo chown 1000:100 /data/hot       # the containers run as user 1000 ("ray")
```

Then start the head:

```bash
docker run -d --name ray-head --restart unless-stopped \
  --network host --shm-size=2g \
  -e NODE_IP=10.0.0.20 \
  -v /data/hot:/data/hot \
  idcp-ray-head:1.0.0
```

What each part means:

| Part | Meaning |
|---|---|
| `-d` | run in the background |
| `--name ray-head` | the container's name, for the commands later |
| `--restart unless-stopped` | start it again after a reboot or a crash |
| `--network host` | use the machine's network directly. **Needed** when Ray runs on several machines: Ray's ports must be reachable from the other machines as they are |
| `--shm-size=2g` | shared memory for Ray's object store |
| `-e NODE_IP=...` | this machine's address, so the workers find the head at it |
| `-v /data/hot:/data/hot` | the shared folder (step 9) |
| `idcp-ray-head:1.0.0` | the image; it starts `ray start --head --num-cpus=0 ...` by itself |

**Check** (wait 20 seconds):

```bash
docker ps                       # ray-head is "Up"
docker exec ray-head ray status # shows "Active: 1 node_..." (the head) and "0.0/0.0 CPU"
```

The **dashboard** is now at `http://10.0.0.20:8265` in a browser.

## 7. Start the workers

On **each** worker machine, with **that machine's own** address in `NODE_IP`.

First the shared folder, as on the head:

```bash
sudo mkdir -p /data/hot && sudo chown 1000:100 /data/hot
```

**A worker without GPU:**

```bash
docker run -d --name ray-worker --restart unless-stopped \
  --network host --shm-size=8g \
  -e RAY_ADDRESS=10.0.0.20:6379 \
  -e NUM_CPUS=8 \
  -e NODE_IP=10.0.0.21 \
  -v /data/hot:/data/hot \
  idcp-ray-worker:1.0.0
```

**A worker with GPUs** (after step 3): the image's own start command does not pass GPUs, so give the whole command,
with `--num-gpus` set to the number of GPUs `nvidia-smi` shows:

```bash
docker run -d --name ray-worker --restart unless-stopped \
  --network host --shm-size=16g --gpus all \
  -v /data/hot:/data/hot \
  idcp-ray-worker:1.0.0 \
  /bin/bash -c "exec ray start --address=10.0.0.20:6379 --num-cpus=8 --num-gpus=1 --node-ip-address=10.0.0.22 --block"
```

| Part | Meaning |
|---|---|
| `RAY_ADDRESS` / `--address` | the head's address and port 6379 |
| `NUM_CPUS` / `--num-cpus` | how many tasks (IDCP: steps) this machine runs at once; usually its number of cores (`nproc` prints it) |
| `--num-gpus` | how many GPUs this machine offers to Ray |
| `--gpus all` | gives the machine's GPUs to the container (step 3) |
| `--shm-size` | shared memory for Ray's object store: about 30 % of the machine's memory (`free -g` shows it) |
| `NODE_IP` / `--node-ip-address` | **this** machine's address |

Only **one worker container per machine**: with `--network host`, two would want the same ports. Use `NUM_CPUS` to
give one worker more work instead.

**Check** on the head (wait 20 seconds):

```bash
docker exec ray-head ray status
```

It must show one more node under **Active** for each worker, and under **Resources** the total CPUs (and GPUs), e.g.
`0.0/16.0 CPU` and `0.0/1.0 GPU`.

## 8. Check the cluster (and a GPU test)

**Which machine gives what:**

```bash
docker exec ray-head python -c "
import ray; ray.init(address='auto', logging_level='ERROR')
for n in ray.nodes():
    print(n['NodeManagerAddress'], n['Alive'], n['Resources'].get('CPU'), n['Resources'].get('GPU'))"
```

One line per machine, e.g. `10.0.0.22 True 8.0 1.0`.

**A task on every worker** (shows that work really runs there):

```bash
docker exec ray-head python -c "
import ray, socket; ray.init(address='auto', logging_level='ERROR')
@ray.remote(num_cpus=1)
def where(): return socket.gethostname()
print(sorted(set(ray.get([where.remote() for _ in range(20)]))))"
```

It prints the names of the worker machines.

**A GPU test** (only with a GPU worker):

```bash
docker exec ray-head python -c "
import ray, subprocess; ray.init(address='auto', logging_level='ERROR')
@ray.remote(num_gpus=1)
def gpu(): return subprocess.run(['nvidia-smi', '-L'], capture_output=True, text=True).stdout
print(ray.get(gpu.remote()))"
```

It prints the GPU, e.g. `GPU 0: NVIDIA ... (UUID: GPU-...)`: Ray sent the task to a GPU worker, and the GPU is
visible there.

**Note about GPU libraries.** The images hold IDCP's libraries, but no GPU computing libraries such as PyTorch. Code
that computes on the GPU brings its own: as the operator's *Requirements* (e.g. `torch==2.5.1`; PyTorch's Linux
packages include the CUDA libraries they need, only the driver of step 3 must be on the machine), or in a worker
image made for it. The driver must be new enough for the CUDA version of the library (`nvidia-smi` shows the
highest CUDA version the driver supports, top right).

## 9. Connect it to IDCP (optional)

For IDCP to run its flows on this cluster, three things must agree.

**9.1 IDCP knows the head.** On the IDCP server, in IDCP's `.env` (next to `docker-compose.yml`):

```
IDFP_RAY_DASHBOARD=http://10.0.0.20:8265          # where IDCP submits runs
IDFP_RAY_DASHBOARD_PUBLIC=http://10.0.0.20:8265   # the link to the Ray dashboard in IDCP's pages
IDFP_API_URL_FOR_WORKERS=http://10.0.0.10:8080    # how the cluster calls back to IDCP (the IDCP server's address)
```

Then start IDCP without its own Ray containers:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=0
docker compose stop ray-head
```

**9.2 The cluster reaches IDCP's storage.** IDCP's default storage addresses (`http://minio-cold:9000`,
`http://minio-warm:9000`) are names that exist only inside IDCP's own Docker network. In IDCP, **Storage** → edit
each backend → **Endpoint URL**: `http://10.0.0.10:9300` (cold) and `http://10.0.0.10:9310` (warm), or your MinIO
server's address. Allow the cluster's machines through the IDCP server's firewall for ports 8080, 9300 and 9310.

**9.3 The shared folder.** A *Shared folder* storage backend (such as `hot`, `/data/hot`) must be the same folder on
the IDCP server and on every Ray machine: mount the same network file system (NFS, 3FS, …) at `/data/hot` on all of
them (IDCP docs: **Storage → Storage on another server**). Without it, flows that use `hot` fail on this cluster; flows
that use only MinIO storage work.

**9.4 The package server** (for operators' *Requirements*): add `-e PIP_INDEX_URL=https://<company pip server>/simple`
to the `docker run` commands of steps 6 and 7.

**Check:** IDCP → **Admin → Cluster** lists the head and the workers. Run a small flow: it should succeed, and the Ray
dashboard (**Jobs**) shows its run.

## 10. Everyday commands

| To | Command (on that machine) |
|---|---|
| see whether Ray runs | `docker ps` (and `docker exec ray-head ray status` on the head) |
| see a container's messages | `docker logs --tail 50 ray-worker` |
| stop / start a worker | `docker stop ray-worker` / `docker start ray-worker` |
| restart the whole cluster | restart the head first (`docker restart ray-head`), then every worker (`docker restart ray-worker`) |
| change a setting (e.g. more CPUs) | remove the container and start it again with the new setting: `docker rm -f ray-worker`, then step 7 |
| install a newer version | load the new `.tar` (step 4), `docker rm -f ray-worker` (or `ray-head`), start it again with the new tag; the head and all workers must have the **same version** |
| remove Ray from a machine | `docker rm -f ray-worker` and `docker rmi idcp-ray-worker:1.0.0` |

## 11. Problems

| What you see | Why | What to do |
|---|---|---|
| `permission denied ... docker.sock` | your user may not use Docker yet | step 2, *let your user run Docker*, then log out and in |
| `docker exec ray-head ray status` shows only the head | the worker cannot reach the head, or has a wrong address | on the worker: `docker logs ray-worker`; check `RAY_ADDRESS`/`NODE_IP`, and the firewall (step 5); `ping 10.0.0.20` from the worker |
| the worker's log says *version mismatch* | head and worker are different versions | load the same version on all machines |
| a worker shows `0.0/0.0 GPU` | `--gpus all` or `--num-gpus` is missing, or the toolkit is not set up | step 3's check; then step 7, *a worker with GPUs* |
| `could not select device driver "" with capabilities: [[gpu]]` | the NVIDIA Container Toolkit is missing or Docker was not restarted | step 3.2 |
| tasks fail with *out of memory* or the worker restarts | too many tasks for the memory | lower `NUM_CPUS`, or give the machine more memory |
| the dashboard does not open from your PC | the firewall on the head | step 5, the dashboard rule |
| IDCP runs stay *queued* | IDCP cannot reach `http://10.0.0.20:8265` | step 9.1; from the IDCP server: `curl http://10.0.0.20:8265/api/version` must answer |
| IDCP runs fail with connection errors | the cluster cannot reach IDCP's API or storage | step 9.1 (`IDFP_API_URL_FOR_WORKERS`) and 9.2 |

On Kubernetes, the same images run as Deployments (`deploy/k8s`) or under KubeRay (`deploy/k8s-kuberay`): see
[kubernetes.md](kubernetes.md).
