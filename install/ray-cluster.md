# Ray on other machines (with the Docker images), step by step

This guide sets up a **Ray cluster on machines of their own**, for example a few servers with GPUs for a test, using
IDCP's Ray image. It is written for people who have not installed Ray or Docker before: every step says what to
type, what you should see, and what to do when it is different.

You need nothing of IDCP on these machines except the Ray image file. At the end (step 9) you can connect the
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

[The whole install at a glance](#the-whole-install-at-a-glance) lists every step in order, with where to type it.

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
- IDCP has **one** Ray image for the head and the workers: `idcp-ray`, with Ray (2.49.2), Python (3.12) and IDCP's
  libraries. Its start script picks the role: a container started with `RAY_ADDRESS` (the head's address) is a
  worker, one without it is the head (or say it with `-e RAY_ROLE=head` or `-e RAY_ROLE=worker`). `idcp-ray` has no
  PyTorch and no CUDA: it is for every flow without a GPU. GPU machines use the GPU image `idcp-ray-gpu-ocrfix`: the
  same start script, plus PyTorch with CUDA for all GPU flows, the ocrfix flows included (step 4). These two are the
  only Ray images of a release.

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

### The whole install at a glance

The order that worked on four Ubuntu 24.04 GPU servers without internet (`server01` first a head with 6a, later a working
GPU head with 6b; `server02`–`04` GPU workers), with an IDCP server on the same network. *Download PC* is any computer with internet (Linux, or Git Bash
on Windows).

| # | Where | What | Step |
|---|---|---|---|
| 1 | every server | note the address (`hostname -I`), Ubuntu name (`lsb_release -cs`), kernel (`uname -r`), GPU (`lspci \| grep -i nvidia`) | 1, 2.1, 3.1.1 |
| 2 | download PC | download Docker and the NVIDIA Container Toolkit (`.deb` files) | 2.2 |
| 3 | download PC | download the NVIDIA driver (only if `nvidia-smi` is missing on the servers) | 3.1.2, 3.1.3 |
| 4 | download PC | copy `~/ray-offline` and the image file to the servers (GPU servers: the GPU image file) | 2.3, 4 |
| 5 | every server | install Docker, add your user to the `docker` group, **log out and in** | 2.4 |
| 6 | GPU servers | install the driver and reboot; `nvidia-smi` shows the GPU | 3.1.4 |
| 7 | GPU servers | install the toolkit, `nvidia-ctk runtime configure`, **restart Docker** | 3.2 |
| 8 | every server | check the image file, `docker load`; GPU servers: `docker run --rm --gpus all <image> nvidia-smi` | 4, 3.2 check |
| 9 | every server | set `HEAD_IP` and `MY_IP`; open the firewall between the servers; make `/data/hot` | 4, 5, 6 |
| 10 | head | start the head | 6 |
| 11 | each worker | start the worker | 7 |
| 12 | head | `ray status`, the GPU test on every GPU | 8 |
| 13 | IDCP server and servers | same IDCP run code, `.env` settings, firewall, storage addresses | 9 |
| 14 | IDCP | upload the models for the GPU operators (the release folder's `models/`) to `cold:/models/`; run `example-gpu-text-models` | 9.5 |

## 1. What you need

| What | Where to get it |
|---|---|
| 2 or more machines with Ubuntu, 64-bit (x86_64), that can reach each other on the network | — |
| on each: a user that may use `sudo`, and 30 GB free disk (a GPU machine: 80 GB, for the 24 GB GPU image, its 11.6 GB file while loading, and the models it copies) | — |
| `idcp-ray-1.1.0.tar.gz` (1.2 GB) and its `.sha256` file (for every machine: the head and the workers) | the release folder: `images/` |
| GPU machines: `idcp-ray-gpu-ocrfix-1.3.1.tar.gz` (11.6 GB) and its `.sha256` file, in place of the one above | the release folder: `images/` (it is made in the ocrfix project and put there next to the other image files) |
| GPU machines: an NVIDIA GPU, with NVIDIA driver 580 or newer | — (step 3) |
| the model folders for the GPU operators | the release folder: `models/`, next to the kit (step 9.5) |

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

From **Windows PowerShell** the loop is written differently, and a variable right before `:` must be written `${n}`
(otherwise PowerShell stops with *Variable reference is not valid. ':' was not followed by a valid variable name
character*):

```powershell
foreach ($n in 1..4) { scp -r ray-offline "user@server0${n}:~/" }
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

**3.1 The driver.** Check: `nvidia-smi` prints a table with your GPU(s) and a *Driver Version*. The GPU image
(step 4) needs driver **580 or newer**. If the version is 580 or higher, go to 3.2. If the command is missing (or says
*couldn't communicate with the NVIDIA driver*), or the version is lower, install the driver.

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

The GPU image's vLLM (the ocrfix flows) is built for CUDA 13, which no longer supports Maxwell, Pascal or Volta GPUs:
for the ocrfix flows the Ray machines need a Turing or newer GPU.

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

`nvidia-ctk runtime configure` prints *Wrote updated config to /etc/docker/daemon.json* and *It is recommended that
docker daemon be restarted*: that is the expected result, not an error; the `systemctl restart docker` after it is
that restart. (Containers with `--restart unless-stopped` start again by themselves.)

**Check** (after step 4, when the image is loaded):

```bash
docker run --rm --gpus all idcp-ray-gpu-ocrfix:1.3.1 nvidia-smi
```

It must print the same GPU table as on the machine. If it says *could not select device driver*, the toolkit is
missing or Docker was not restarted.

Look at **Memory-Usage** in that table. Inside a container, *No running processes found* is normal (the container
does not see the machine's programs), but if much memory is already used (e.g. `29198MiB / 32607MiB`) or
**GPU-Util** is high, another program on the machine uses the GPU. Run `nvidia-smi` on the machine itself: its
*Processes* list names it. Stop it if it is not needed; otherwise Ray's GPU tasks share the GPU with it and get only
the memory that is left.

## 4. Load the images

Copy the image file to every machine: the same file for the head and the workers. With `scp`, from the machine that
has the files:

```bash
scp idcp-ray-1.1.0.tar.gz idcp-ray-1.1.0.tar.gz.sha256 user@10.0.0.20:~/
scp idcp-ray-1.1.0.tar.gz idcp-ray-1.1.0.tar.gz.sha256 user@10.0.0.21:~/
```

On each machine, in the folder with the files:

```bash
sha256sum -c idcp-ray-1.1.0.tar.gz.sha256     # must print: OK   (a damaged copy prints FAILED: copy it again)
docker load -i idcp-ray-1.1.0.tar.gz          # prints: Loaded image: idcp-ray:1.1.0 (and idcp-ray:dev, the same image)
```

Loading takes a minute or two.

- `sha256sum` prints `FAILED`: the copy is damaged; copy the file again.
- `docker load` prints `permission denied while trying to connect to the docker API`: your user may not use Docker
  yet; step 2, *let your user run Docker*, then log out and in.

**Check:** `docker images | grep idcp-ray` lists the image with the tag `1.1.0`.

**GPU machines: load the GPU image instead.** Every GPU flow needs PyTorch with CUDA: IDCP's `topic_classify`,
`text_embed`, `text_classify` and `semantic_dedup`, and the ocrfix flows. All of them run on the GPU image
`idcp-ray-gpu-ocrfix:1.3.1`, again one image for the head and the workers, with the same start script and settings
as `idcp-ray`. It holds the plain image's packages, plus PyTorch 2.11 for CUDA 12.8 (RTX 20xx to RTX 50xx),
xformers and sentence-transformers for IDCP's GPU operators, and a second Python environment, `/opt/ocrfix-env`
(vLLM 0.35 with PyTorch 2.14 for CUDA 13), for the ocrfix flows. It needs NVIDIA driver **580 or newer** and the NVIDIA
Container Toolkit on the machine (step 3: they are installed on the machine, not in the image). It holds **no
models** (step 9.5). Its file is `idcp-ray-gpu-ocrfix-1.3.1.tar.gz` (11.6 GB), in the release folder's `images/`.
Copy it to every GPU machine, the head included if it also works (6b):

```bash
scp idcp-ray-gpu-ocrfix-1.3.1.tar.gz idcp-ray-gpu-ocrfix-1.3.1.tar.gz.sha256 user@10.0.0.21:~/
```

On each GPU machine:

```bash
sha256sum -c idcp-ray-gpu-ocrfix-1.3.1.tar.gz.sha256   # OK
docker load -i idcp-ray-gpu-ocrfix-1.3.1.tar.gz        # Loaded image: idcp-ray-gpu-ocrfix:1.3.1
rm idcp-ray-gpu-ocrfix-1.3.1.tar.gz                    # optional: frees 11.6 GB
```

A machine without a GPU keeps the plain image. GPU steps then run only on the GPU machines: Ray places a step that
asks for a GPU only where one is free.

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
mkdir -p ~/idcp-models && sudo chown 1000:100 ~/idcp-models   # 6b only: the machine's copies of the models (step 9.5)
```

Then start the head, in **one** of the two ways you chose in *Plan first*.

**6a. A head that only coordinates** (no work on it; its GPU, if any, stays unused):

```bash
docker run -d --name ray-head --restart unless-stopped \
  --network host --shm-size=2g \
  -e NODE_IP=$MY_IP \
  -v /data/hot:/data/hot \
  idcp-ray:1.1.0
```

**6b. A head that also works**, with its CPUs and GPUs (after step 3 on the head, with the GPU image loaded).
`NUM_CPUS` and `NUM_GPUS` say what it offers; keep 2 CPUs free for the head's own work (Ray's control processes,
the dashboard and the IDCP run drivers). `$(nvidia-smi -L | wc -l)` counts this machine's GPUs:

```bash
docker run -d --name ray-head --restart unless-stopped \
  --network host --shm-size=16g --gpus all \
  -e NODE_IP=$MY_IP \
  -e NUM_CPUS=$(( $(nproc) - 2 )) \
  -e NUM_GPUS=$(nvidia-smi -L | wc -l) \
  -v /data/hot:/data/hot \
  -v ~/idcp-models:/home/ray/.cache/idfp/models \
  idcp-ray-gpu-ocrfix:1.3.1
```

(A head without a GPU that also works: the plain image `idcp-ray:1.1.0` with `-e NUM_CPUS=...`, without
`--gpus all` and `NUM_GPUS`.)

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
| `idcp-ray:1.1.0` | the image; without `RAY_ADDRESS` it starts as the head (`ray start --head ...`) by itself, with no CPUs offered unless `NUM_CPUS` is set (6a) |
| `--gpus all`, `NUM_CPUS`, `NUM_GPUS` (6b) | give the machine's GPUs to the container, and offer its CPUs and GPUs to Ray |
| `-v ~/idcp-models:/home/ray/.cache/idfp/models` (6b) | the machine's copies of the models, kept when the container is recreated (step 9.5) |
| `idcp-ray-gpu-ocrfix:1.3.1` (6b) | the GPU image (step 4); it starts as the head in the same way |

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
mkdir -p ~/idcp-models && sudo chown 1000:100 ~/idcp-models   # 7b only: the machine's copies of the models (step 9.5)
```

**7a. A worker without GPU:**

```bash
docker run -d --name ray-worker --restart unless-stopped \
  --network host --shm-size=8g \
  -e RAY_ADDRESS=$HEAD_IP:6379 \
  -e NUM_CPUS=$(nproc) \
  -e NODE_IP=$MY_IP \
  -v /data/hot:/data/hot \
  idcp-ray:1.1.0
```

**7b. A worker with GPUs** (after step 3, with the GPU image loaded); `$(nvidia-smi -L | wc -l)` counts this
machine's GPUs:

```bash
docker run -d --name ray-worker --restart unless-stopped \
  --network host --shm-size=16g --gpus all \
  -e RAY_ADDRESS=$HEAD_IP:6379 \
  -e NUM_CPUS=$(nproc) \
  -e NUM_GPUS=$(nvidia-smi -L | wc -l) \
  -e NODE_IP=$MY_IP \
  -v /data/hot:/data/hot \
  -v ~/idcp-models:/home/ray/.cache/idfp/models \
  idcp-ray-gpu-ocrfix:1.3.1
```

(To offer fewer CPUs than the machine has, write a number in place of `$(nproc)`, e.g. `-e NUM_CPUS=8`.)

| Part | Meaning |
|---|---|
| `RAY_ADDRESS` / `--address` | the head's address and port 6379. With it, the image starts as a worker |
| `NUM_CPUS` / `--num-cpus` | how many tasks (IDCP: steps) this machine runs at once; usually its number of cores (`nproc` prints it) |
| `NUM_GPUS` | how many GPUs this machine offers to Ray |
| `--gpus all` | gives the machine's GPUs to the container (step 3) |
| `-v ~/idcp-models:...` | the machine's copies of the models, kept when the container is recreated (step 9.5) |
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

**A GPU test on every GPU** (only with GPU workers): one task per GPU, all at once:

```bash
docker exec ray-head python -c "
import ray, socket, subprocess; ray.init(address='auto', logging_level='ERROR')
n = int(ray.cluster_resources().get('GPU', 0))
@ray.remote(num_gpus=1)
def gpu(): return socket.gethostname() + ': ' + subprocess.run(['nvidia-smi', '-L'], capture_output=True, text=True).stdout.strip()
print(*ray.get([gpu.remote() for _ in range(n)]), sep='\n')"
```

It prints one line per GPU, e.g.

```
server02: GPU 0: NVIDIA GeForce RTX 5090 (UUID: GPU-...)
server04: GPU 0: NVIDIA GeForce RTX 5090 (UUID: GPU-...)
server03: GPU 0: NVIDIA GeForce RTX 4090 (UUID: GPU-...)
```

Ray sent a task to every GPU worker, and the GPU is visible there. A machine missing from the list: check its
`docker logs ray-worker` and step 7b.

**The Ray dashboard** (`http://<head>:8265`, *Cluster*) and IDCP's dashboard (*Ray workers*) show each machine's
GPU: the model, its use now and its memory.

**Note about GPU libraries.** The plain image `idcp-ray` holds IDCP's libraries, but no GPU computing libraries such as PyTorch. Code
that computes on the GPU brings its own: as the operator's *Requirements* (e.g. `torch>=2.7`; PyTorch's Linux
packages include the CUDA libraries they need, only the driver of step 3 must be on the machine), or in a worker
image made for it. The driver must be new enough for the CUDA version of the library (`nvidia-smi` shows the
highest CUDA version the driver supports, top right).

The library must also support **every GPU model** in the cluster, because Ray may send a task to any of them. The
newest GPUs need new builds: RTX 50xx (and other Blackwell GPUs) need PyTorch 2.7 or newer built for CUDA 12.8 or
newer; older builds fail there with *no kernel image is available for execution on the device*. A cluster with RTX
4090 and RTX 5090 together works with such a build.

## 9. Connect it to IDCP (optional)

For IDCP to run its flows on this cluster, these things must agree.

**9.0 The same IDCP version.** The Ray image contains IDCP's run code (`/app/runtime`). It must be the version of
the IDCP server, or runs and operator checks can fail (for example *No module named idfp.runtime.requirements*).
Compare: `docker exec ray-head ls /app/runtime/idfp/runtime/` on the head and `ls runtime/idfp/runtime/` in IDCP's
folder list the same files. If they differ, either load the Ray image of the same release as the IDCP server
(step 4), or, for a test, give the containers IDCP's current run code: copy the two folders `runtime/idfp` and
`runtime/flowsdk` of IDCP to every Ray machine (e.g. `scp -r runtime/idfp runtime/flowsdk user@server02:~/idcp-runtime/`
after `ssh user@server02 mkdir -p idcp-runtime`), and add
`-v ~/idcp-runtime/idfp:/app/runtime/idfp:ro -v ~/idcp-runtime/flowsdk:/app/runtime/flowsdk:ro` to the `docker run`
commands of steps 6 and 7 (remove the container with `docker rm -f` and start it again).

From a Windows IDCP server, in PowerShell in IDCP's folder (servers `server01`–`04` with the login names
`server01`–`04` and the addresses `10.0.0.201`–`204` as an example; note `${n}` before `:`):

```powershell
foreach ($n in 1..4) { $s = "server0$n"; ssh "$s@10.0.0.20${n}" "mkdir -p idcp-runtime"; scp -r runtime\idfp runtime\flowsdk "$s@10.0.0.20${n}:~/idcp-runtime/" }
```

Then, e.g. on a worker without GPU:

```bash
docker rm -f ray-worker
docker run -d --name ray-worker --restart unless-stopped --network host --shm-size=8g \
  -v /data/hot:/data/hot \
  -v ~/idcp-runtime/idfp:/app/runtime/idfp:ro -v ~/idcp-runtime/flowsdk:/app/runtime/flowsdk:ro \
  idcp-ray:1.1.0 \
  /bin/bash -c "exec ray start --address=$HEAD_IP:6379 --num-cpus=$(nproc) --node-ip-address=$MY_IP --block"
```

Check on the head: `docker exec ray-head ls /app/runtime/idfp/runtime/` now lists `requirements.py` too. After each
IDCP update, copy the two folders again and `docker restart ray-head` / `docker restart ray-worker`.

Images built from the same IDCP version as the server (the images of step 4 from the server's release, such as the
GPU image `idcp-ray-gpu-ocrfix:1.3.1`) already hold the current run code: start them **without** these two
`-v ~/idcp-runtime/...` mounts, or the older copied folders hide the image's newer code (an operator then fails with
*No module named idfp.models*).

After the containers are started again, the Ray dashboard lists the old ones as **DEAD** until the head restarts
(each start gets a new node id, and after a while Ray forgets the old one's address); IDCP's dashboard hides such
old nodes and shows how many it hid (*3 old nodes hidden*). A machine that is really down, with its address still
known, stays listed as dead.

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

On a development setup (`docker-compose.yml` alone), only the API needs to start again with the new settings:

```bash
docker compose up -d --no-deps api           # --no-deps: do not start IDCP's own Ray again
docker compose stop ray-head ray-worker
```

The settings are read when the API starts; IDCP's pages show the cluster (**Admin → Cluster**, the dashboard's
*Ray workers*) but cannot change its address. To go back to IDCP's own Ray, remove the three lines from `.env`, then
`docker compose up -d` again.

IDCP installed **without Docker** (CentOS, `install/centos.md` part B): put the same three lines in
`/etc/idcp/idcp.env` (replace the lines that are already there), then `sudo systemctl restart idcp-api` and
`sudo systemctl disable --now idcp-ray` (IDCP's own Ray is not needed any more). IDCP on **Kubernetes**: change the
same three values in `deploy/k8s/config.yaml`, then `kubectl apply -f deploy/k8s/config.yaml`,
`kubectl -n idcp rollout restart deployment api`, and `kubectl -n idcp scale deployment ray-head ray-worker --replicas=0`.

**9.2 The cluster reaches IDCP's storage.** IDCP's default storage addresses (`http://minio-cold:9000`,
`http://minio-warm:9000`) are names that exist only inside IDCP's own Docker network. In IDCP, **Storage** → edit
each backend → **Endpoint URL**: `http://10.0.0.10:9300` (cold) and `http://10.0.0.10:9310` (warm), or your MinIO
server's address. Allow the cluster's machines through the IDCP server's firewall for ports 8080, 9300 and 9310
(and 27027 if flows use IDCP's MongoDB). On a Windows IDCP server, in PowerShell **as administrator** (with your
network's range):

```powershell
New-NetFirewallRule -DisplayName "IDCP for Ray cluster" -Direction Inbound -Protocol TCP -LocalPort 8080,9300,9310,27027 -RemoteAddress 10.0.0.0/24 -Action Allow
```

On a Linux IDCP server: `sudo ufw allow from 10.0.0.0/24 to any port 8080,9300,9310,27027 proto tcp`.

Check from a Ray machine:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://10.0.0.10:8080/api/v1/health     # 401 or 200: reachable (401 = needs sign-in, fine)
curl -s -o /dev/null -w '%{http_code}\n' http://10.0.0.10:9300/minio/health/live  # 200
curl -s -o /dev/null -w '%{http_code}\n' http://10.0.0.10:9310/minio/health/live  # 200
```

`000` means not reachable: the firewall, or a wrong address.

The same holds for **data connections** (Admin → Connections) that flows read from or write to: an address such as
`mongodb://mongo:27017` works only inside IDCP's Docker network; use the IDCP server's address and published port
(e.g. `mongodb://10.0.0.10:27027`) or the database server's own address.

**9.3 The shared folder.** A *Shared folder* storage backend (such as `hot`, `/data/hot`) must be the same folder on
the IDCP server and on every Ray machine: mount the same network file system (NFS, 3FS, …) at `/data/hot` on all of
them (IDCP docs: **Storage → Storage on another server**). Without it, flows that use `hot` fail on this cluster; flows
that use only MinIO storage work.

**9.4 The package server** (for operators' *Requirements*): add `-e PIP_INDEX_URL=https://<company pip server>/simple`
to the `docker run` commands of steps 6 and 7.

**9.5 Models for the GPU operators.** The GPU operators read their model from IDCP storage and copy it once to each
machine; no Ray machine downloads anything. The models are **not** in the images and not in the kit: they are
folders in the release folder's `models/`, next to the kit (like `images/`): `all-MiniLM-L6-v2` (92 MB, for
`text_embed`), `fineweb-edu-classifier` (439 MB, for `text_classify`) and `topic-classifier-nourl` (550 MB, for
`topic_classify`). Upload each folder into `cold:/models/`: IDCP → **Storage → cold**, **New folder**
`models`, open it, then **Upload a folder** for each model folder (its files and subfolders go along as they are), so
you get `cold:/models/all-MiniLM-L6-v2/...`, `cold:/models/fineweb-edu-classifier/...` and
`cold:/models/topic-classifier-nourl/...`.
The operators' defaults point there (`idfp://cold/models/all-MiniLM-L6-v2`): an address in IDCP storage, not a path on
the Ray machines. Each machine copies a model once into its Ray container (`/home/ray/.cache/idfp/models/`), the first
time a step there needs it. The `docker run` commands of 6b and 7b mount `~/idcp-models` there, so the copies stay on the
machine when the container is recreated (for a CPU machine that runs model steps, add the same
`-v ~/idcp-models:/home/ray/.cache/idfp/models` to 6a or 7a, after `mkdir -p ~/idcp-models && sudo chown 1000:100 ~/idcp-models`). A container started without it
keeps its copies inside: before you remove it (a new image, a new setting), take them out once, so that nothing is
copied again: `docker cp ray-worker:/home/ray/.cache/idfp/models/. ~/idcp-models/` (`ray-head` on the head). Another model: download its folder on
a PC with internet (`tools/offline/pack.ps1 -Only Models`), copy it to the IDCP server, upload it the same way, and
give its `idfp://...` path in the step's *model* parameter. Large language models such as Qwen3-8B (for the ocrfix
flows) are not in the release: upload your own copy into storage (for example `big:/models/Qwen3-8B`, step 9.6) and
give it as the flows' `model` parameter.
A Ray image can also hold models itself, in `/opt/idcp-models/<name>/`. The images of a release hold none; the ocrfix
image can be built with models inside (the `MODELS` option of its `build.sh`, in the ocrfix project): a step then
uses that copy and copies nothing, as long as it has the same files as the model in IDCP storage (or storage has no
such model). When a newer model is uploaded to storage, each machine copies the new one as usual.

**9.6 Large data on the cluster's own disks (optional).** When the IDCP server's disk is too small for test or work
data, run one more MinIO on a Ray machine with a large disk and add it in IDCP as a storage backend. On the machine,
after loading the MinIO image IDCP uses (its file `minio-2025.4.22.tar.gz` is in the release folder's `images/`; copy and load it as in step 4):

```bash
mkdir -p ~/idcp-big
docker run -d --name idcp-minio-big --restart unless-stopped -p 9400:9000 -p 9401:9001 \
  -e MINIO_ROOT_USER=idcp-big -e MINIO_ROOT_PASSWORD='<a long password>' -e MINIO_DEFAULT_BUCKETS=big \
  -v ~/idcp-big:/bitnami/minio/data bitnamilegacy/minio:2025.4.22
```

Then IDCP → **Storage → New backend**: S3, endpoint `http://10.0.0.20:9400`, bucket `big`, the user and password
above. A flow writes its run's files there with *Run settings → Storage* `big` (`execution.storage: big`). The
console is at `http://10.0.0.20:9401`; the data folder on the disk holds MinIO's own files, not readable copies, so
look at the files in IDCP's **Storage** page or in that console.

**Check:** IDCP → **Admin → Cluster** lists the head and the workers. Run a small flow: it should succeed, and the Ray
dashboard (**Jobs**) shows its run. (A flow with no published version answers *the flow has no published version
yet*: publish it, or run its working copy from the editor.)

**9.7 Operators that need their own Python environment (optional).** Some operator packages run a program that
needs other versions of the same libraries than the GPU image has: for example a language-model server (vLLM)
with its own PyTorch. The GPU image `idcp-ray-gpu-ocrfix` is made this way: the ocrfix flows' environment is already
inside (`/opt/ocrfix-env`), so they need nothing of this step. For another such package, the environment is made once as a separate Python environment (a *venv*) at a fixed path,
on the GPU image's own Python, and given to the containers in one of two ways:

- **mounted:** the environment is a folder on each Ray machine, e.g. `~/myenv`, and steps 6 and 7 add
  `-v ~/myenv:/opt/myenv:ro`. Good while you try things: a change is a copy of the folder.
- **in an image of its own** (the better way once it works): an image built on IDCP's GPU image with the environment
  inside, so a Ray machine needs only that image. Its `Dockerfile` takes three lines more than the GPU image:

  ```dockerfile
  FROM idcp-ray-gpu-ocrfix:1.3.1
  COPY --chown=ray:users myenv /opt/myenv
  ENV TZ=UTC
  ```

  The start script comes with the GPU image, so the new image too starts as the head or as a worker (with
  `RAY_ADDRESS`), like `idcp-ray-gpu-ocrfix`. Build it **on a Ray
  machine that has the GPU image and the folder**: nothing is downloaded. An operator package may come with such a
  `Dockerfile` and a `build.sh`; then follow its instructions.

Then copy the new image to the other Ray machines and switch the cluster to it (step 10.1).

## 10. Everyday commands

| To | Command (on that machine) |
|---|---|
| see whether Ray runs | `docker ps` (and `docker exec ray-head ray status` on the head) |
| see a container's messages | `docker logs --tail 50 ray-worker` |
| stop / start a worker | `docker stop ray-worker` / `docker start ray-worker` |
| restart the whole cluster | restart the head first (`docker restart ray-head`), then every worker (`docker restart ray-worker`) |
| change a setting (e.g. more CPUs) | remove the container and start it again with the new setting: `docker rm -f ray-worker`, then step 7 |
| install a newer version | load the new image file (step 4), `docker rm -f ray-worker` (or `ray-head`), start it again with the new tag; the head and all workers must have the **same version** (step 10.1, step by step) |
| remove Ray from a machine | `docker rm -f ray-worker` (or `ray-head`) and `docker rmi idcp-ray:1.1.0` (GPU machines: `docker rmi idcp-ray-gpu-ocrfix:1.3.1`) |

### 10.1 Switching the cluster to another image

For a new IDCP release or an image of your own (step 9.7). The example: the head on `10.0.0.20`, a GPU worker on
`10.0.0.21`, the new image `idcp-ray-gpu-ocrfix:1.3.1` (one image: the head and the worker both start from it).

1. **No runs are going on.** In IDCP, **Runs**: nothing *running* or *queued*. Switching restarts Ray, which stops
   every run on the cluster.
2. **Every machine has the new image.** With an image file (`idcp-ray-gpu-ocrfix-1.3.1.tar.gz`): step 4. From a machine
   that already has it, copy it over the local network without a file in between (from a PC that reaches both;
   it takes some minutes):

   ```bash
   ssh user@10.0.0.20 docker save idcp-ray-gpu-ocrfix:1.3.1 | ssh user@10.0.0.21 docker load
   ```

   To keep a file of it on the PC as well: `ssh user@10.0.0.20 docker save idcp-ray-gpu-ocrfix:1.3.1 | gzip > idcp-ray-gpu-ocrfix-1.3.1.tar.gz`
   (`docker load -i` reads it as it is).
3. **The model copies stay** (step 9.5): if the containers were started without `-v ~/idcp-models:...`, take the
   copies out first, on each machine: `mkdir -p ~/idcp-models && docker cp ray-worker:/home/ray/.cache/idfp/models/. ~/idcp-models/`.
4. **Note the current settings**, to start the new container the same way:
   `docker inspect ray-worker --format '{{json .Config.Env}} {{json .HostConfig.Binds}}'`.
5. **The head first:** `docker rm -f ray-head`, then the `docker run` of step 6 with the new image `idcp-ray-gpu-ocrfix:1.3.1` (and
   `-v ~/idcp-models:/home/ray/.cache/idfp/models`; without mounts the new image already holds, e.g. `~/idcp-runtime`
   or a mounted environment such as `~/ocrfix-env`).
6. **Then every worker:** `docker rm -f ray-worker`, then the `docker run` of step 7 with the same image
   `idcp-ray-gpu-ocrfix:1.3.1` (its `RAY_ADDRESS` makes it a worker).
7. **Check:** `docker exec ray-head ray status` lists every machine with its CPUs and GPUs (step 8), and a small flow
   runs (for GPU operators: a small run of one GPU flow).

To go back, the same with the old tag: the old image stays on the machines until you remove it
(`docker rmi <old image>:<old version>`).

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
| `nvidia-ctk` prints *It is recommended that docker daemon be restarted* | expected: the setting was written | `sudo systemctl restart docker` (step 3.2) |
| `nvidia-smi` shows much GPU memory used or high GPU-Util, but *No running processes found* in a container | another program on the machine uses the GPU; containers do not see the machine's programs | `nvidia-smi` on the machine itself shows it (step 3.2, check) |
| GPU tasks fail with *no kernel image is available for execution on the device* | the GPU library is too old for this GPU (e.g. RTX 50xx) | a newer build, e.g. PyTorch 2.7+ for CUDA 12.8+ (step 8, note) |
| PowerShell: *Variable reference is not valid. ':' was not followed by a valid variable name character* | `"$n:"` in a PowerShell string | write `${n}:` (step 2.3) |
| the Ray dashboard lists old nodes as **DEAD** | containers were started again; Ray keeps the old node ids until the head restarts | nothing to do; `docker restart ray-head` clears them (then restart the workers) |
| IDCP runs or operator checks fail with *No module named idfp.runtime...* | the Ray image holds another IDCP version than the IDCP server | step 9.0 |
| a GPU step fails with *No module named 'torch'*, or the operator page shows *install* for `torch` in the requirements check | the head or a worker runs the plain image | step 4, *GPU image*; start the GPU machines and the head with `idcp-ray-gpu-ocrfix:1.3.1` (6b, 7b), then open the operator page again |
| a GPU step is refused: *no node of the cluster has that much* (1 GPU) | the GPU machines were started without `--gpus all` or `NUM_GPUS` | 6b / 7b; `ray status` must show `0.0/N GPU` |
| *No module named idfp.models* | the containers mount an older copy of IDCP's run code | step 9.0: start the GPU image without the `-v ~/idcp-runtime/...` mounts |
| a model step fails: *model idfp://cold/models/...: no files there* | the model is not in IDCP storage | step 9.5 |
| after a new image or a restart, the first GPU run spends minutes copying its model again | the containers keep the model copies inside, not in `~/idcp-models` | step 9.5: the `-v ~/idcp-models:...` mount (step 10.1 keeps the copies when switching) |
| an operator fails with *No such file or directory: /opt/.../bin/python* | its own Python environment is neither mounted nor in the image | step 9.7 |
| `could not select device driver "" with capabilities: [[gpu]]` | the NVIDIA Container Toolkit is missing or Docker was not restarted | step 3.2 |
| tasks fail with *out of memory* or the worker restarts | too many tasks for the memory | lower `NUM_CPUS`, or give the machine more memory |
| the dashboard does not open from your PC | the firewall on the head | step 5, the dashboard rule |
| IDCP runs stay *queued* | IDCP cannot reach `http://10.0.0.20:8265` | step 9.1; from the IDCP server: `curl http://10.0.0.20:8265/api/version` must answer |
| IDCP runs fail with connection errors | the cluster cannot reach IDCP's API or storage | step 9.1 (`IDFP_API_URL_FOR_WORKERS`) and 9.2 |

On Kubernetes, the same images run as Deployments (`deploy/k8s`) or under KubeRay (`deploy/k8s-kuberay`): see
[kubernetes.md](kubernetes.md).
