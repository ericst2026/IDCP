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

### Plan first: which machine does what

Pick one machine as the **head**; all others are **workers**. Then find your case:

| Your machines | Head | Workers | Steps |
|---|---|---|---|
| no GPUs | coordinates only (6a) | CPU workers (7a) | 2, 4–8 |
| GPUs on the workers only | coordinates only (6a) | GPU workers (7b) | 2, 3 on the workers, 4–8 |
| **every machine has GPUs**, and the head's GPU may stay unused (simplest; what IDCP expects) | coordinates only (6a) | GPU workers (7b) | 2, 3 on the workers, 4–8 |
| **every machine has GPUs**, and the head's GPU should work too (e.g. a GPU test with few machines) | head that also works (6b) | GPU workers (7b) | 2, 3 on **all**, 4–8 |

Example: four GPU servers `server01` to `server04`, `server01` as head. With 6a, three GPUs work (`server02`–`04`);
with 6b, all four. For a cluster IDCP will use, 6a is better: IDCP's run drivers live on the head, and steps should
not compete with them. For a GPU test cluster on its own, 6b uses every GPU.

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

Docker runs the images. Check first whether it is there: `docker --version`.

- It prints a version (e.g. `Docker version 29.1.3`): go to the end of this step (*let your user run Docker*).
- It prints `Command 'docker' not found, but can be installed with: sudo apt install docker.io ... or podman-docker`:
  Docker is not installed. Install it as below; choose **`docker.io`**, not `podman-docker`.

**With internet** (the simplest):

```bash
sudo apt-get update
sudo apt-get install -y docker.io
sudo systemctl enable --now docker
```

**Without internet** (the servers cannot download): download the files on another computer that has internet, copy
them to the servers, and install them there. One download serves all the servers, and it also fetches the NVIDIA
Container Toolkit files for step 3, so you do this only once.

**2.1 Find the server's Ubuntu name.** On one server: `lsb_release -cs`. It prints `noble` (Ubuntu 24.04) or
`jammy` (Ubuntu 22.04). Also check `dpkg --print-architecture`: it must print `amd64`.

**2.2 Download** on the computer with internet. It can be any Linux terminal (CentOS, Rocky, Ubuntu…) or Git Bash on
Windows; it does not need to be Ubuntu, because it only downloads files. Set `U` to the name from 2.1:

```bash
U=noble                                   # the server's Ubuntu name from 2.1
mkdir -p ~/ray-offline/docker ~/ray-offline/nvidia

# Docker: the newest version of the 5 packages
cd ~/ray-offline/docker
B=https://download.docker.com/linux/ubuntu/dists/$U/pool/stable/amd64
L=$(curl -fsSL $B/)
for p in containerd.io docker-ce docker-ce-cli docker-buildx-plugin docker-compose-plugin; do
  f=$(echo "$L" | grep -o "\"${p}_[^\"]*\.deb\"" | tr -d '"' | sort -V | tail -1)
  curl -fLO "$B/$f"
done

# NVIDIA Container Toolkit (for step 3): the newest version of the 4 packages
cd ~/ray-offline/nvidia
N=https://nvidia.github.io/libnvidia-container/stable/deb/amd64
P=$(curl -fsSL $N/Packages)
for p in libnvidia-container1 libnvidia-container-tools nvidia-container-toolkit-base nvidia-container-toolkit; do
  f=$(echo "$P" | awk '/^Filename:/{print $2}' | grep "/${p}_" | sort -V | tail -1)
  curl -fLO "$N/${f#./}"
done

ls -l ~/ray-offline/docker ~/ray-offline/nvidia
```

**Check:** 5 files in `docker`, for example `docker-ce_29.10.2-1~ubuntu.24.04~noble_amd64.deb`, and 4 files in
`nvidia`, for example `nvidia-container-toolkit_1.20.3-1_amd64.deb`, all with the same version. If a `curl` line
prints an error, or a file is missing, run the commands again; if it still fails, check that this computer can open
`https://download.docker.com` and `https://nvidia.github.io`.

**2.3 Copy** the folder to every server. Do it from the download computer with `scp` (replace `user` with your login
name on the servers), or use a USB stick:

```bash
for s in server01 server02 server03 server04; do scp -r ~/ray-offline user@$s:~/; done
```

**2.4 Install** on each server:

```bash
cd ~/ray-offline
sudo dpkg -i docker/*.deb
sudo systemctl enable --now docker
docker --version          # with sudo until the next step: sudo docker --version
```

If `dpkg` prints *dependency problems … is not installed*, the server is missing a basic Ubuntu package (usually
`iptables` or `libseccomp2`). Download that package for your Ubuntu name from `https://packages.ubuntu.com` (choose
`amd64`), copy it to the server, install it with `sudo dpkg -i <file>.deb`, then run `sudo dpkg -i docker/*.deb`
again.

The `nvidia/` files are installed in step 3.

**Let your user run Docker** without typing `sudo` each time:

```bash
sudo usermod -aG docker $USER
```

Then **log out and in again**: over SSH, type `exit` and connect again (or reboot). Until then, every `docker` command
answers `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock`. (`newgrp docker`
applies it to the current terminal only, without logging out.)

**Check:**

```bash
groups                          # the list includes: docker
docker run --rm hello-world     # prints "Hello from Docker!" (needs internet; offline, "docker info" printing Server Version is enough)
```

Do this on **every** machine, the head included.

(CentOS / Rocky / RHEL: `sudo dnf install -y docker-ce docker-ce-cli containerd.io` from Docker's repository, or the
`.rpm` files of the IDCP release kit; see [centos.md](centos.md), part A.)

## 3. GPU machines only: the NVIDIA driver and the NVIDIA Container Toolkit

Do this step on every machine whose GPU Ray should use: the GPU workers, and the head too if you chose 6b. Skip it on
machines without a GPU, and on a head that only coordinates (6a).

A container can use the GPU only when two things are on the machine itself: the **NVIDIA driver**, and the **NVIDIA
Container Toolkit**, which hands the GPU to containers. The images do not need to contain anything for this.

**3.1 The driver.** Check: `nvidia-smi` prints a table with your GPU(s) and a *Driver Version*. If it does, go to
3.2. If the command is missing (or says *couldn't communicate with the NVIDIA driver*), install the driver.

**With internet:**

```bash
sudo ubuntu-drivers install        # installs the recommended driver
sudo reboot
```

After the reboot, `nvidia-smi` must show the GPU(s).

**Without internet.** You use Ubuntu's own driver packages. Their kernel part is already built and signed for each
Ubuntu kernel, so the server needs no compiler, and Secure Boot works. You download the packages with a temporary
Ubuntu container on the computer with internet (the same computer as in step 2).

*3.1.1 Note three things on the server:*

```bash
lspci | grep -i nvidia     # the GPU model, e.g. "NVIDIA Corporation GA100 [A100 PCIe 40GB]"
uname -r                   # the kernel, e.g. 6.8.0-90-generic
lsb_release -cs            # the Ubuntu name, e.g. noble
```

Run `uname -r` on **every** GPU server: if two kernels differ, download the driver for each (see 3.1.3).

*3.1.2 Choose the driver branch* from the GPU model:

| GPU | Branch | `OPEN` |
|---|---|---|
| Turing or newer: RTX 20xx/30xx/40xx/50xx, T4, A10, A30, A40, A100, L4, L40, H100, H200, B200 and newer | the newest number in the list below | `-open` |
| Maxwell, Pascal or Volta: GTX 9xx/10xx, Titan X/Xp/V, P4, P40, P100, V100 | `580` (the last branch for these GPUs) | empty |
| Kepler or older (GTX 7xx, K80) | not supported by these packages | — |

To list the branches (on the computer with internet; use `podman` instead of `docker` if that is what it has; on
CentOS `sudo dnf install -y podman` installs it):

```bash
docker run --rm ubuntu:24.04 bash -c "apt-get update -qq && apt-cache search --names-only '^nvidia-headless-no-dkms-[0-9]+-server-open$'"
```

It prints lines like `nvidia-headless-no-dkms-595-server-open`; the number is the branch. (For Ubuntu 22.04 use
`ubuntu:22.04` here and below.)

*3.1.3 Download* (on the computer with internet). Set the three values from 3.1.1 and 3.1.2:

```bash
K=6.8.0-90-generic    # uname -r of the server
BR=595                # the branch from 3.1.2
OPEN=-open            # -open, or OPEN= (empty) for Maxwell/Pascal/Volta

mkdir -p ~/ray-offline/nvidia-driver
docker run --rm -v ~/ray-offline/nvidia-driver:/out:Z ubuntu:24.04 bash -c "
  mkdir -p /out/partial && apt-get update -qq &&
  apt-get install -y --download-only --no-install-recommends -o Dir::Cache::archives=/out \
    nvidia-headless-no-dkms-$BR-server$OPEN nvidia-utils-$BR-server \
    linux-modules-nvidia-$BR-server$OPEN-$K &&
  rm -rf /out/partial /out/lock"
sudo chown -R $USER ~/ray-offline/nvidia-driver
ls ~/ray-offline/nvidia-driver
```

The folder now holds about 20 to 40 `.deb` files (the driver, `nvidia-smi`, the kernel part for kernel `K`, and what
they need). Some of them, such as the kernel itself, are already on the server; that does no harm.

- *Unable to locate package linux-modules-nvidia-…-$K*: this branch has no build for that kernel. Replace
  `linux-modules-nvidia-$BR-server$OPEN-$K` with `linux-modules-nvidia-$BR-server$OPEN-generic` and run it again: it
  also downloads the newest Ubuntu kernel, and the server starts with that kernel after the reboot in 3.1.4.
- Servers with different kernels: add one `linux-modules-nvidia-$BR-server$OPEN-<kernel>` per kernel to the list.

Copy the folder to the GPU servers as in step 2.3 (`scp -r ~/ray-offline/nvidia-driver user@server02:~/ray-offline/`).

*3.1.4 Install* on each GPU server:

```bash
cd ~/ray-offline/nvidia-driver
sudo apt-get install -y --no-install-recommends ./*.deb
sudo reboot
```

`apt-get` with `./*.deb` installs only from these files, in the right order. If it says that a package *is not going
to be installed* or *has no installation candidate*, a file is missing: download again with that package name added
to the list in 3.1.3.

After the reboot:

```bash
nvidia-smi                 # the table with your GPU(s) and the Driver Version
```

If `nvidia-smi` says *couldn't communicate with the NVIDIA driver*: check that `uname -r` is the kernel you downloaded
for; if it is not, download the kernel part for the running kernel (3.1.3) and install it.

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

**3.2 without internet:** use the `nvidia/` files you downloaded and copied in step 2 (2.2 and 2.3):

```bash
cd ~/ray-offline
sudo dpkg -i nvidia/*.deb
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
```

Check: `nvidia-ctk --version` prints the toolkit version.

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

(on the head the same with `idcp-ray-head-1.0.0.tar`). Loading takes a minute or two.

- `sha256sum` prints `FAILED`: the copy is damaged; copy the file again.
- `docker load` prints `permission denied while trying to connect to the docker API`: your user may not use Docker
  yet; step 2, *let your user run Docker*, then log out and in.

**Check:** `docker images | grep idcp-ray` lists the image with the tag `1.0.0`.

**Set two names for the next steps.** On each machine, before steps 6 and 7, type these two lines (with the head's
real address); the commands below use them, so you can copy them unchanged on every machine:

```bash
HEAD_IP=10.0.0.20                          # the head's address: the same on every machine
MY_IP=$(hostname -I | awk '{print $1}')    # this machine's address
echo "head: $HEAD_IP  me: $MY_IP  cpus: $(nproc)"
```

Check that `me:` shows this machine's address in your network (not one starting with `172.17.`, which is Docker's
own; if it does, type `MY_IP=` and the right address from `hostname -I`). The names last until you close the
terminal.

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

Then start the head, in **one** of the two ways you chose in *Plan first*.

**6a. A head that only coordinates** (no work on it; its GPU, if any, stays unused):

```bash
docker run -d --name ray-head --restart unless-stopped \
  --network host --shm-size=2g \
  -e NODE_IP=$MY_IP \
  -v /data/hot:/data/hot \
  idcp-ray-head:1.0.0
```

**6b. A head that also works**, with its CPUs and GPUs (after step 3 on the head). The image's own start command
offers no CPUs, so give the whole command; `$(nproc)` and `$(nvidia-smi -L | wc -l)` count this machine's CPUs and
GPUs:

```bash
docker run -d --name ray-head --restart unless-stopped \
  --network host --shm-size=16g --gpus all \
  -v /data/hot:/data/hot \
  idcp-ray-head:1.0.0 \
  /bin/bash -c "exec ray start --head --port=6379 --dashboard-host=0.0.0.0 --dashboard-port=8265 --num-cpus=$(nproc) --num-gpus=$(nvidia-smi -L | wc -l) --node-ip-address=$MY_IP --block"
```

What each part means:

| Part | Meaning |
|---|---|
| `-d` | run in the background |
| `--name ray-head` | the container's name, for the commands later |
| `--restart unless-stopped` | start it again after a reboot or a crash |
| `--network host` | use the machine's network directly. **Needed** when Ray runs on several machines: Ray's ports must be reachable from the other machines as they are |
| `--shm-size=2g` | shared memory for Ray's object store |
| `-e NODE_IP=...` / `--node-ip-address` | this machine's address, so the workers find the head at it |
| `-v /data/hot:/data/hot` | the shared folder (step 9) |
| `idcp-ray-head:1.0.0` | the image; without a command after it, it starts `ray start --head --num-cpus=0 ...` by itself (6a) |
| `--gpus all`, `--num-cpus`, `--num-gpus` (6b) | give the machine's GPUs to the container, and offer its CPUs and GPUs to Ray |

**Check** (wait 20 seconds):

```bash
docker ps                       # ray-head is "Up"
docker exec ray-head ray status # "Active: 1 node_..." (the head); 6a: "0.0/0.0 CPU"; 6b: its CPUs and GPUs
```

If `docker ps` does not list `ray-head`, it stopped: `docker logs ray-head` shows why (see *Problems*).

The **dashboard** is now at `http://10.0.0.20:8265` in a browser.

## 7. Start the workers

On **each** worker machine. With `HEAD_IP` and `MY_IP` set (end of step 4), the commands are the same on every
worker: copy them unchanged.

First the shared folder, as on the head:

```bash
sudo mkdir -p /data/hot && sudo chown 1000:100 /data/hot
```

**7a. A worker without GPU:**

```bash
docker run -d --name ray-worker --restart unless-stopped \
  --network host --shm-size=8g \
  -e RAY_ADDRESS=$HEAD_IP:6379 \
  -e NUM_CPUS=$(nproc) \
  -e NODE_IP=$MY_IP \
  -v /data/hot:/data/hot \
  idcp-ray-worker:1.0.0
```

**7b. A worker with GPUs** (after step 3): the image's own start command does not pass GPUs, so give the whole
command; `$(nvidia-smi -L | wc -l)` counts this machine's GPUs:

```bash
docker run -d --name ray-worker --restart unless-stopped \
  --network host --shm-size=16g --gpus all \
  -v /data/hot:/data/hot \
  idcp-ray-worker:1.0.0 \
  /bin/bash -c "exec ray start --address=$HEAD_IP:6379 --num-cpus=$(nproc) --num-gpus=$(nvidia-smi -L | wc -l) --node-ip-address=$MY_IP --block"
```

(To offer fewer CPUs than the machine has, write a number in place of `$(nproc)`, e.g. `--num-cpus=8`.)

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
| `Command 'docker' not found, but can be installed with: ...` | Docker is not installed on this machine | step 2: `sudo apt-get install -y docker.io` (not `podman-docker`); without internet, 2.1 to 2.4 |
| `dpkg: dependency problems prevent configuration of docker-ce` | the server lacks a basic Ubuntu package that Docker needs | step 2.4: download the package it names, `sudo dpkg -i` it, then `sudo dpkg -i docker/*.deb` again |
| `nvidia-smi: command not found`, or *NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver* | the driver is missing, or it was built for another kernel than the running one | step 3.1; offline, compare `uname -r` with the `K` you downloaded for |
| `Unable to locate package linux-modules-nvidia-...` while downloading the driver | the driver branch has no build for that kernel | 3.1.3: use `...-generic` instead of the kernel version |
| `curl: (22) ... 404` during the download | the Ubuntu name in `U=` is wrong | `lsb_release -cs` on the server, set `U=` to it, run 2.2 again |
| `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock` | your user may not use Docker yet, or you have not logged in again since | step 2, *let your user run Docker*, then `exit` and connect again; `groups` must list `docker` |
| `sha256sum` prints `FAILED` | the copied file is damaged or incomplete | copy it again |
| `docker run` says `Conflict. The container name "/ray-worker" is already in use` | it was started before | `docker rm -f ray-worker`, then the `docker run` again |
| the worker or head stops at once; `docker logs` says the address or port is in use | a Ray container already runs on this machine (only one per machine with `--network host`) | `docker ps -a`; remove the extra one with `docker rm -f <name>` |
| `--address=:6379` or `--node-ip-address= ` in an error | `HEAD_IP` or `MY_IP` is not set in this terminal | the two lines at the end of step 4, then the command again |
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
