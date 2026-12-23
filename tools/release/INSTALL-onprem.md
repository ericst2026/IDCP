# Install IDCP from this kit

No step needs internet access. Every command is run **inside the kit folder** (the folder this file is in).

**The images are not in this kit.** With Docker or Kubernetes, first copy the image files that `IMAGES.txt` names,
each with its `.sha256` file, into a folder `images` next to the kit folder (or into `images` inside it). They are in
the folder `images` next to the kit in the release folder. Without Docker no image is needed. More: `README.md`,
*The images*.

## 1. Choose

| You have | Use | Needs |
| --- | --- | --- |
| a CentOS 8 server (or RHEL 8, Rocky Linux 8, AlmaLinux 8) | **Docker** (recommended) | 16 GB of memory, 40 GB of free disk |
| the same, where Docker is not allowed | **without Docker** (systemd services) | 16 GB of memory, 20 GB of free disk |
| a Kubernetes cluster, or a CentOS 8 server for k3s | **Kubernetes** | 16 GB of memory on the nodes |
| a Windows 10 or 11 PC | **Docker Desktop** | 16 GB of memory, 40 GB of free disk |
| a Windows PC where Docker is not allowed | **without Docker** (for trying; no Ray) | 8 GB of memory |

## 2. Run one command

**CentOS 8 with Docker**

```bash
sudo bash scripts/install-centos-docker.sh
```

**CentOS 8 without Docker**

```bash
sudo bash scripts/install-centos-native.sh
```

**Kubernetes** (installs k3s first if `kubectl` reaches no cluster)

```bash
sudo bash scripts/install-k8s.sh
```

**Windows with Docker Desktop.** A script cannot install Docker Desktop: it needs a restart of the computer and your
answers. Install it first: `docs/install/windows.md`, steps A2 and A3 (the installers are in `installers\windows`).
A `.sh` script cannot be used on Windows: use PowerShell.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows-docker.ps1
```

**Windows without Docker**

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows-native.ps1
```

Each script takes two optional places: the kit folder and the install folder (default `/opt/idcp`, on Windows
`C:\idcp`). On Linux: `sudo bash scripts/install-centos-docker.sh /mnt/usb/idcp-onprem-1.1.0 /srv/idcp`. On Windows:
`-Kit E:\idcp-onprem-1.1.0 -Install D:\idcp`.

A script can be run again: a step that is done is skipped, and keys that exist are kept. It stops at the first
error with a line that starts with `STOPPED:` and says what to do.

## 3. Check

The script ends with its own check: the health of the API, a sign-in, and one run of the example flow
`example-db-to-db`. Then it prints the address of the web app.

**Check:** the last lines say `IDCP is installed and running`, and the address opens the sign-in page.
Sign in as `admin` / `admin1234` and change the password: the round initial at the top right, then **Account**.

## 4. Afterwards

- Keep a copy of the master key (`IDFP_SECRET_KEY`) somewhere safe, apart from backups. The script says where it is.
- Everyday commands, updates and problems: the guide of your case in `docs/install/`.
- A newer kit: unpack it, copy its image files into `images` next to it, and run the same script again from the new
  kit folder.
