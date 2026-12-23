# IDCP install guide

IDCP can be installed **with or without internet**, on **Windows** or **CentOS**, in **Docker**, in **Kubernetes**, or directly on the machine. Each has its own step-by-step guide. They assume no experience with Docker, Node.js or Kubernetes, and each step ends with a check so you know it worked.

## 1. Pick your guide

| You want to | Guide |
|---|---|
| make the two kits for machines **without internet** (do this first, on a PC with internet) | [install/offline-bundle.md](install/offline-bundle.md) |
| develop IDCP on a machine without internet | [install/offline-development.md](install/offline-development.md) |
| install on **Windows** (with Docker Desktop, or directly without Docker) | [install/windows.md](install/windows.md) |
| install on **CentOS** (with Docker, or directly without Docker) | [install/centos.md](install/centos.md) |
| install on **Kubernetes** (your own cluster, or a small one made from the kit; Ray as Deployments or with KubeRay) | [install/kubernetes.md](install/kubernetes.md) |
| run **Ray on machines of their own** (more workers, GPU servers), step by step with the Docker images | [install/ray-cluster.md](install/ray-cluster.md) |
| look up a Docker command, a port, how to move data, or a problem | [install/docker.md](install/docker.md) |

**Quick way: one command.** Once the kit is on the machine, one script does a whole guide: it installs, starts and checks IDCP, and prints the address to open. Each guide starts with its command. With Docker or Kubernetes, also copy the image files the kit's `IMAGES.txt` names (they are not in the kit) into a folder `images` next to the kit folder.

| Machine | Script (in the kit's `scripts` folder; in the project: `tools/install/`) |
|---|---|
| CentOS 8 with Docker | `install-centos-docker.sh` |
| CentOS 8 without Docker | `install-centos-native.sh` |
| Kubernetes (your cluster, or k3s from the kit) | `install-k8s.sh` |
| Windows with Docker Desktop | `install-windows-docker.ps1` |
| Windows without Docker | `install-windows-native.ps1` |
| a development environment (from the development kit) | `dev-docker.sh` (Linux), `dev-docker.ps1` (Windows with Docker Desktop), `dev-windows.ps1` (Windows without Docker) |

## 2. Which way to run it

| Way | Good for | Where the work runs | Guide |
|---|---|---|---|
| **Docker, development** | changing IDCP's code on your computer | Ray in containers (2 workers) | Windows part A, CentOS part A |
| **Docker, production** | a server that people use | Ray in containers | Windows part A, CentOS part A |
| **Kubernetes** | a server that must grow to several machines | Ray pods | Kubernetes |
| **Directly on Windows** | developing and trying IDCP on a PC without Docker | inside the API's own process (no Ray) | Windows part B |
| **Directly on CentOS** | a server where containers are not allowed | Ray on the machine | CentOS part B |

If you are not sure: use **Docker**. It is the way IDCP is developed and tested.

## 3. What IDCP is made of

Every way of installing sets up the same parts:

| Part | What it does |
|---|---|
| MongoDB | the platform's database (flows, operators, runs, users) |
| cold and warm storage | files: raw files (cold), run work areas (warm). MinIO, or plain folders on Windows without Docker |
| hot storage | a shared folder for published results |
| Ray | the machines that do the work (a head and workers) |
| API | the server the web app talks to |
| search node | Elasticsearch: behind the Search page and content search (optional: without it, search runs on MongoDB) |
| seed | runs once at the first start: fills in operators, flows, demo data and the accounts |
| web app | the pages you open in a browser |

## 4. The first sign-in

| User ID | Password | Role |
|---|---|---|
| `admin` | `admin1234` | admin |
| `engineer` | `engineer1234` | engineer (demo account) |
| `viewer` | `viewer1234` | viewer (demo account) |

These passwords are public (they are in this guide). Change the admin password at once (the round initial at the top right → **Account → Password**), and disable the two demo accounts on a real server (**Admin → Users**).

After signing in, open **Docs** in the left sidebar: **Overview** has a tour of the screens, **Your first flow** and **Writing operators** are hands-on tutorials.
