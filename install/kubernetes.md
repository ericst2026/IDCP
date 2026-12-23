# IDCP on Kubernetes

IDCP runs on Kubernetes from the same images as in Docker. The files that describe it are in `deploy/k8s/`:

| File | What it creates |
|---|---|
| `namespace.yaml` | the namespace `idcp` (everything lives in it) |
| `config.yaml` | the settings, and the volume of the hot tier |
| `data.yaml` | MongoDB, MinIO cold, MinIO warm, the search node (each with its own volume) |
| `ray.yaml` | the Ray head and 2 Ray workers |
| `api.yaml` | the API, and the seed (a job that runs once) |
| `web.yaml` | the web app, on port 30080 of every node |
| `kustomization.yaml` | ties the files together, and names the images |

**What you will have at the end:** the web app at `http://<a node's address>:30080`.

**Time needed:** about 1 hour (1.5 hours if you also install Kubernetes itself).

**Not tested on a cluster:** the files were checked to be valid (`kubectl kustomize deploy/k8s` prints every object, with the Ray image of the head and the workers), and they use the same images, settings and start commands as the Docker setup. They were not applied to a real cluster while this guide was written, and the k3s install of step 1 was not run. If a pod does not start, see *Problems* at the end.

Without internet you need the release kit `idcp-onprem-<version>.tar` ([offline-bundle.md](offline-bundle.md)), unpacked to `/opt/idcp-kit` as in [centos.md](centos.md), *Before part A or B*, and the image files it names, in `/opt/images` (the same step 1, as for part A).

---

## Quick way: one command

One script does every step of this guide. Unpack the kit on the machine as `/opt/idcp-kit`, with the image files in `/opt/images` ([centos.md](centos.md), *Before part A or B*, steps 1 and 2), then run:

```bash
sudo bash /opt/idcp-kit/scripts/install-k8s.sh
```

- If `kubectl` on this machine already reaches a cluster, IDCP is installed into that cluster.
- If not, the script first installs **k3s** from the kit on this machine (CentOS 8), then IDCP.

Each script prints the step it is at, stops at the first error with a message that says what to do, and ends with this guide's checks (the API answers, sign-in works, one example run ends *succeeded*) and the address to open. It makes the keys itself and never shows them. You can run it again: a step that is already done is skipped, and keys that exist are kept.

On a cluster that is not k3s on this machine, the script cannot load the images for you: do step 2 below first. The project in another folder than `/opt/idcp`: give the kit folder and the install folder, for example `sudo bash scripts/install-k8s.sh /opt/idcp-kit /srv/idcp`.

The rest of this guide is the same work by hand, step by step. Use it to see what the script did, or when a step fails.

---

## 1. Get a cluster

**You already have a cluster:** you need `kubectl` working against it, a default storage class (`kubectl get storageclass` shows one marked *default*), and about 12 GB of memory and 6 CPUs free. Go to step 2.

**You have no cluster:** install **k3s**, a small complete Kubernetes, from the kit. On a CentOS 8 server (16 GB memory or more; the same on CentOS Stream 9 with a kit made for it):

1. Prepare the system. `$BUNDLE_REPO` makes `dnf` install only from the kit:

   ```bash
   BUNDLE_REPO="--repofrompath=idcp,file:///opt/idcp-kit/installers/linux/el8/rpms --repo=idcp --nogpgcheck --setopt=idcp.module_hotfixes=true"
   sudo dnf $BUNDLE_REPO install -y container-selinux policycoreutils-python-utils
   sudo dnf $BUNDLE_REPO install -y /opt/idcp-kit/installers/k3s/k3s-selinux-*.rpm
   echo "vm.max_map_count=262144" | sudo tee /etc/sysctl.d/99-idcp.conf
   sudo sysctl --system
   ```

2. Open the firewall for the cluster's own traffic and for IDCP's two ports:

   ```bash
   sudo firewall-cmd --permanent --add-port=6443/tcp
   sudo firewall-cmd --permanent --zone=trusted --add-source=10.42.0.0/16
   sudo firewall-cmd --permanent --zone=trusted --add-source=10.43.0.0/16
   sudo firewall-cmd --permanent --add-port=30080/tcp --add-port=30266/tcp
   sudo firewall-cmd --reload
   ```

3. Put k3s and its images in place, then install it. The two `INSTALL_K3S_SKIP_...` settings stop the script from downloading:

   ```bash
   sudo install -m 755 /opt/idcp-kit/installers/k3s/k3s /usr/local/bin/k3s
   sudo mkdir -p /var/lib/rancher/k3s/agent/images
   sudo cp /opt/idcp-kit/installers/k3s/k3s-airgap-images-amd64.tar.zst /var/lib/rancher/k3s/agent/images/
   sudo INSTALL_K3S_SKIP_DOWNLOAD=true INSTALL_K3S_SKIP_SELINUX_RPM=true sh /opt/idcp-kit/installers/k3s/install.sh
   ```

4. Let your user use `kubectl`:

   ```bash
   mkdir -p ~/.kube
   sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER: ~/.kube/config
   echo 'export KUBECONFIG=~/.kube/config' >> ~/.bashrc && export KUBECONFIG=~/.kube/config
   ```

**Check:**

```bash
kubectl get nodes               # one node, STATUS Ready (may take a minute)
kubectl get storageclass        # local-path (default)
```

## 2. Give the cluster the images

A cluster without internet cannot pull images, so you bring them. Pick the way that fits your cluster.

The images are files of their own, one per image, each with its `.sha256` file: the six files the kit's `IMAGES.txt` names (`idcp-api-<version>.tar.gz`, `idcp-web-<version>.tar.gz`, `idcp-ray-<version>.tar.gz`, `idcp-search-<version>.tar.gz`, `mongo-7.tar.gz`, `minio-2025.4.22.tar.gz`). Here they are in `/opt/images`, next to the kit folder.

**k3s (one node, or a few):** import the files on **every node**:

```bash
sudo bash /opt/idcp-kit/scripts/load-images.sh --containerd
```

It finds each file the kit's `IMAGES.txt` names (in `/opt/images` or `/opt/idcp-kit/images`), checks it against its `.sha256` file and imports it. By hand, one file at a time:

```bash
cd /opt/images
sha256sum -c idcp-api-1.1.0.tar.gz.sha256                           # must print: OK
gunzip -c idcp-api-1.1.0.tar.gz | sudo /usr/local/bin/k3s ctr images import -
```

(and the same for the other five files). The full path `/usr/local/bin/k3s` is needed because `sudo` on CentOS 8 does not look in `/usr/local/bin`.

**Check:** `sudo /usr/local/bin/k3s ctr images ls | grep -E "idcp|mongo|minio"` lists `idcp-api`, `idcp-ray`, `idcp-search`, `idcp-web`, `mongo` and `minio`. `idcp-ray` is one image for the Ray head and the Ray workers.

**A cluster with its own image registry:** on a machine with Docker that can reach the registry, load the images, give them the registry's name and push them. Replace `registry.example.internal/idcp` with your registry:

```bash
bash /opt/idcp-kit/scripts/load-images.sh registry.example.internal/idcp
```

It loads the image files into Docker, then tags and pushes each image, for example `idcp-api:1.1.0` as `registry.example.internal/idcp/idcp-api:1.1.0`. (That machine needs the kit folder and the image files too, in a folder `images` next to it.)

Then tell IDCP's files the new names: in `deploy/k8s/kustomization.yaml`, set each `newName` and leave `newTag` as it is (the kit's version), for example

```yaml
  - name: idcp-api
    newName: registry.example.internal/idcp/idcp-api
    newTag: 1.1.0
```

(and the same for `idcp-ray`, `idcp-search`, `idcp-web`, `mongo` and `bitnamilegacy/minio` → `registry.example.internal/idcp/minio`).

## 3. Copy the project

Only the folder `deploy/k8s` is needed, on the machine where you run `kubectl`:

```bash
sudo mkdir -p /opt/idcp && sudo cp -r /opt/idcp-kit/app /opt/idcp/IDCP && sudo chown -R $USER: /opt/idcp
cd /opt/idcp/IDCP
```

## 4. Create the keys

IDCP needs three secret values. They are kept in a Kubernetes secret, not in a file:

```bash
kubectl create namespace idcp
kubectl -n idcp create secret generic idcp-secrets \
  --from-literal=IDFP_SECRET_KEY="$(openssl rand -base64 32)" \
  --from-literal=IDFP_JWT_SECRET="$(openssl rand -base64 32)" \
  --from-literal=IDFP_WORKER_TOKEN="$(openssl rand -base64 32)"
```

`IDFP_SECRET_KEY` is the master key that encrypts passwords stored in IDCP. **Keep a copy somewhere safe, apart from backups:** without it, stored passwords cannot be read. This prints it:

```bash
kubectl -n idcp get secret idcp-secrets -o jsonpath='{.data.IDFP_SECRET_KEY}' | base64 -d; echo
```

## 5. Check the settings

Open `deploy/k8s/config.yaml` and look at two lines:

| Line | Set it to |
|---|---|
| `IDFP_RAY_DASHBOARD_PUBLIC` | `http://<a node's name or address>:30266`: the Ray dashboard as people's browsers reach it |
| `IDFP_TIMEZONE` | the UTC offset schedules run at: `UTC`, or for example `+09:00` |

Sizes you may want to change before the first start (they are hard to change later):

| What | Where | Default |
|---|---|---|
| disk for MongoDB, cold, warm, search, hot | `storage:` in `data.yaml` and `config.yaml` | 20, 50, 50, 20, 20 GB |
| number of Ray workers | `replicas:` of `ray-worker` in `ray.yaml` | 2 |
| CPUs and memory of one worker | `--num-cpus` and `resources:` of `ray-worker` in `ray.yaml` | 4 CPUs, 8 GB |
| Java memory of the search node | `ES_JAVA_OPTS` and the memory limit in `data.yaml` | 1 GB (limit 2 GB) |

## 6. Start IDCP

```bash
kubectl apply -k deploy/k8s
```

Watch the pods come up (2 to 5 minutes; Ctrl+C stops watching):

```bash
kubectl -n idcp get pods -w
```

Then watch the seed. It installs the storage backends, the demo data, the operators, the flows and the accounts:

```bash
kubectl -n idcp logs -f job/seed
```

Its last line is **`seed complete`**. (While the other parts are still starting it prints *waiting for services*; that is normal.)

**Check:**

```bash
kubectl -n idcp get pods
```

`api`, `web`, `mongo-0`, `minio-cold-0`, `minio-warm-0`, `search-0`, `ray-head` and two `ray-worker` pods are **Running** with `1/1` under READY, and the `seed` pod is **Completed**.

## 7. Sign in and check

1. Open `http://<a node's name or address>:30080`.
2. Sign in with User ID **`admin`** and password **`admin1234`**, then change the password: the round initial at the top right → **Account → Password**. Disable the demo accounts `engineer` and `viewer` under **Admin → Users**.
3. **Dashboard → Ray workers**: *reachable*, **2 workers**. **Storage**: cold, warm and hot are **up**.
4. **Flows → example-db-to-db → Run → Run** and **Flows → pdf-ocr → Run → Run**: both end **succeeded**.
5. **Search → Contents**, type `firmware`: results from the example dataset `cold/tables/tickets-orc` (ORC files); `titanium` finds rows of `cold/tables/products-parquet` (Parquet files). Their first indexing runs a minute or two after the first start.

**A host name in place of the port:** `deploy/k8s/ingress.example.yaml` is an example for a cluster with an ingress controller. Copy it, set your host name, and apply it with `kubectl apply -f`.

## 8. Everyday use

| You want to | Command |
|---|---|
| see what is running | `kubectl -n idcp get pods` |
| see the server's log | `kubectl -n idcp logs -f deploy/api` |
| see why a pod does not start | `kubectl -n idcp describe pod <its name>` (read *Events* at the end) |
| more or fewer workers | `kubectl -n idcp scale deployment ray-worker --replicas=4` |
| restart a part | `kubectl -n idcp rollout restart deployment api` (also `web`, `ray-head`, `ray-worker`) |
| stop IDCP, keep the data | `kubectl -n idcp scale deployment --all --replicas=0` and `kubectl -n idcp scale statefulset --all --replicas=0` |
| start it again | `kubectl apply -k deploy/k8s` |
| remove IDCP **and all its data** | `kubectl delete namespace idcp` |

## 9. Update the code

1. On a machine with Docker, put the new code into the images ([docker.md](docker.md), *Update the code without internet*) and save them:

   ```bash
   V=$(cat /opt/idcp-kit/VERSION)
   docker save -o idcp-update.tar idcp-api:$V idcp-ray:$V idcp-web:$V
   ```

2. Give them to the cluster as in step 2 (`sudo /usr/local/bin/k3s ctr images import idcp-update.tar` on every node, or tag and push).
3. Restart the parts so that they use the new images:

   ```bash
   kubectl -n idcp rollout restart deployment api web ray-head ray-worker
   ```

## 10. A cluster with several nodes

Two things change when the pods can land on different machines:

1. **The hot tier must be reachable from every node.** The API and all Ray pods mount the same volume, `idcp-hot`. In `config.yaml`, change `accessModes: [ReadWriteOnce]` to `[ReadWriteMany]` and add a `storageClassName:` that supports it (NFS, CephFS and similar). On a new installation do this before step 6.
2. **Every node needs the images** (step 2), or use a registry.

Two or more API pods (so IDCP keeps working if one stops): set `replicas: 2` under `api` in `api.yaml`. Only one of them runs schedules at a time.

## Ray with KubeRay (instead of the two Ray Deployments)

**KubeRay** is a Kubernetes operator for Ray: you describe the Ray cluster once (a `RayCluster`), and KubeRay starts
the head and worker pods, checks their health, restarts what fails and can change the number of workers. Use it when
your cluster already runs KubeRay, or when you want those features; otherwise the plain Deployments of steps 1 to 10
are enough. KubeRay does **not** replace IDCP's Ray image: it runs it. `idcp-ray` works for the head and the workers
under KubeRay as it is (checked with KubeRay's start command and health checks).

What the release folder has for it:

| File | What it is |
|---|---|
| `images/kuberay-operator-v1.8.0.tar` (+ `.sha256`) | the KubeRay operator's image (`quay.io/kuberay/operator:v1.8.0`) |
| `k8s/kuberay-operator-1.8.0.tgz` (+ `.sha256`) | its Helm chart: the operator and the `RayCluster` type |
| `deploy/k8s-kuberay/` (in the project) | IDCP with a `RayCluster` in place of the two Ray Deployments |

**1. Give the cluster the KubeRay image** (as step 2 for IDCP's images). k3s, on every node:

```bash
sha256sum -c kuberay-operator-v1.8.0.tar.sha256
sudo /usr/local/bin/k3s ctr images import kuberay-operator-v1.8.0.tar
```

With a registry: `docker load -i kuberay-operator-v1.8.0.tar`, then `docker tag` and `docker push` it as
`<registry>/kuberay/operator:v1.8.0`, and add `--set image.repository=<registry>/kuberay/operator` in step 2.

**2. Install the KubeRay operator** with Helm (a Kubernetes package tool; k3s and most clusters' admins have it, or
copy the single `helm` program from `https://github.com/helm/helm/releases`):

```bash
helm install kuberay-operator k8s/kuberay-operator-1.8.0.tgz --namespace kuberay-system --create-namespace
```

**Check:** `kubectl -n kuberay-system get pods` shows `kuberay-operator-...` *Running*, and `kubectl get crd | grep ray.io`
lists `rayclusters.ray.io`.

**3. Start IDCP with KubeRay.** In step 6, use the folder `deploy/k8s-kuberay` in place of `deploy/k8s`:

```bash
kubectl apply -k deploy/k8s-kuberay
```

It is everything of `deploy/k8s` (and reads its `kustomization.yaml` and `config.yaml`) except the two Ray
Deployments, plus the `RayCluster` `idcp-ray` in `deploy/k8s-kuberay/raycluster.yaml`. The Service `ray-head` stays,
so IDCP's settings do not change. A registry of your own: set `newName` in `deploy/k8s-kuberay/kustomization.yaml` too.
Switching an existing installation: `kubectl -n idcp delete deployment ray-head ray-worker`, then the command above.

**Check:**

```bash
kubectl -n idcp get raycluster              # idcp-ray, STATUS ready, DESIRED WORKERS 2
kubectl -n idcp get pods -l ray.io/cluster=idcp-ray
```

and IDCP → **Admin → Cluster** lists the head and the workers.

**Settings** are in `raycluster.yaml`: the workers' number (`replicas`, between `minReplicas` and `maxReplicas`),
each worker's CPUs (`num-cpus` under `rayStartParams`, equal to its CPU limit) and memory, and `PIP_INDEX_URL` (the
company pip server for operators' *Requirements*). More workers right away:
`kubectl -n idcp patch raycluster idcp-ray --type json -p '[{"op":"replace","path":"/spec/workerGroupSpecs/0/replicas","value":4}]'`.

## 11. Problems

| Problem | What to do |
|---|---|
| a pod shows `ErrImagePull` or `ImagePullBackOff` | the node does not have that image: step 2, on **that** node (`kubectl -n idcp get pod <name> -o wide` shows which) |
| a pod stays `Pending` | `kubectl -n idcp describe pod <name>`: *Insufficient memory/cpu* (lower `resources:` or add a node), or *unbound PersistentVolumeClaim* (no default storage class: `kubectl get storageclass`) |
| `search-0` is in `Init:Error` | the cluster forbids the privileged start step. Delete the `initContainers:` block of `search` in `data.yaml`, set `vm.max_map_count=262144` on every node (step 1.1), and apply again |
| `api` or `seed` shows `CreateContainerConfigError` | the secret is missing: step 4 |
| the `seed` pod restarts a few times | normal while MongoDB and MinIO are still starting; it succeeds once they are up |
| a Ray pod with several nodes: *Multi-Attach error* for `idcp-hot` | step 10.1 |
| the page does not open | the firewall (step 1.2), or the wrong node address: `kubectl get nodes -o wide` |
| **Dashboard → Ray workers** shows 0 workers | `kubectl -n idcp logs deploy/ray-worker`; workers reach the head at `ray-head:6379` |
