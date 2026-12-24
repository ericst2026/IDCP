# Running on Ray
<!-- section: more -->

You never write Ray code in IDCP. You write an operator for **one item**; IDCP and Ray run many copies of it at once on many machines. This page explains, from the beginning, what happens and what each setting in a step's **Execution** tab changes.

## Ray in five minutes

**Ray** is a system that runs Python code on a group of machines (a **cluster**) as if it were one big computer.

| Word | Meaning | In IDCP (local setup) |
|---|---|---|
| **Cluster** | all the machines Ray can use | one head + the workers (Docker containers; the install guide starts two) |
| **Head node** | the machine that coordinates: knows what runs where | `idcp-ray-head`. It offers **0 CPUs** to Ray, so no task or actor is placed on it. The run drivers run here. Ray dashboard: http://localhost:8266 |
| **Worker node** | a machine that does the work | `idcp-ray-worker-1`, `idcp-ray-worker-2`, each with **4 CPUs** and no GPU |
| **CPU / GPU slots** | how much work a node accepts at once: a node with 8 CPUs runs 8 one-CPU jobs at the same time | shown on the Dashboard (**Ray workers**) |
| **Task** | one function call Ray runs somewhere, then forgets | one **batch** of items (strategy `ray_tasks`) |
| **Actor** | a long-lived Python object on a worker; you call it again and again; it keeps what it loaded | one **replica** of your operator (strategy `ray_actors`) |
| **Worker process** | a Python process on a node that runs tasks; Ray reuses it for the next task | where your operator object lives |
| **Driver** | a small program IDCP starts for each run, as a Ray job on the head | hands batches to Ray and reports results to the IDCP server |

Ray's only job is **where** something runs: it puts each task or actor on a node that has the free CPUs/GPUs it asked for, and queues it when none has.

More workers: an admin runs `docker compose up -d --scale ray-worker=3` (3 workers × 4 CPUs = 12 CPUs). New workers join the cluster by themselves; running runs use them at once.

## Where the settings are

Open the flow, click a step, open the **Execution** tab. Each field is empty at first: empty means *the default* (shown in grey in the field). The settings belong to the step, so two steps of one flow can run very differently: a cheap `list_files` step and a GPU model step side by side.

| Field | YAML key | Default | Used by | What it does |
|---|---|---|---|---|
| **Strategy** | `strategy` | `ray_tasks` | all | how a batch reaches your code: `ray_tasks`, `ray_actors` or `local` |
| **Replicas (actors)** | `replicas` | 1 | `ray_actors` | how many long-lived actors the step gets |
| **Batch size** | `batch_size` | 8 (1 for **merge** and **aggregate** steps) | all | items handed over in one call |
| **Max batches in flight** | `max_in_flight` | 16 | `ray_tasks`, `local` | how many batches of this step may be running or queued at once |
| **Max attempts per item** | `max_attempts` | 3 | all | how often an item is tried before it is `failed` |
| **CPUs per task** | `resources.num_cpus` | the operator's own value, else 1 | `ray_tasks`, `ray_actors` | CPUs each task or actor reserves |
| **GPUs per task** | `resources.num_gpus` | the operator's own value, else 0 | `ray_tasks`, `ray_actors` | GPUs each task or actor reserves |
| *(YAML only)* | `resources.memory` | none | `ray_tasks`, `ray_actors` | memory each task or actor reserves, in bytes |
| **GPU memory per task (GB)** | `resources.gpu_memory_gb` | none (not checked) | `ray_tasks`, `ray_actors` | free GPU memory a task needs before it starts (checked, not reserved) |
| **Item cache** | `cache` | on (off when the operator says `deterministic = False`) | all | reuse earlier results of identical items |

Replicas, batch size, max in flight and max attempts must be whole numbers of 1 or more; saving refuses anything else. CPUs and GPUs may be fractions (steps of 0.25 in the editor).

The tab shows only the fields the strategy uses: *Replicas* only for `ray_actors`, *Max batches in flight* only for `ray_tasks` and `local`, and no CPUs or GPUs for `local`.

A step's own **Params** and its operator **version** do not change how it is scheduled; only the fields above do.

## What happens when a step runs

Take a step `clean` (operator `clean_text`) with 1,000 text files coming in.

1. The **IDCP server** has 1,000 `pending` items for `clean` in its ledger.
2. The run's **driver** claims items in **batches** of *Batch size* (default 8): 125 batches. It claims the **biggest items first** (by their `size`), so one huge file does not start last and hold up the end of the run.
3. It hands up to *Max batches in flight* (default 16) batches to Ray at once.
4. **Ray** places each batch on a worker with a free CPU. With 2 workers × 4 CPUs = 8 CPUs, **8 batches run at the same time**; the other 8 wait in Ray's queue.
5. On the worker, IDCP's host code reads the inputs of the batch (up to 16 reads at the same time), calls your `process()` once per item (or `process_batch()` once for the batch), writes the outputs, and returns one result per item.
6. The driver reports the results; the server marks items `done` (or retries failed ones) and immediately creates the next step's items. As each batch finishes, the driver sends the next one.

Steps do not wait for each other: as soon as `clean` has finished its first items, the next step can start on them (**streaming**). Only an **aggregate** waits until its input step is complete. When several steps have work, the driver fills them in flow order (earlier steps first), every second or so.

So the speed is about: *items ÷ (batches running at once × batch size) × time per batch*. If one file takes 2 seconds and 8 batches of 8 run at once: 1,000 items ÷ 64 at a time ≈ 16 rounds × 16 s ≈ 4–5 minutes.

### Source steps are different

A **source** step (such as `list_files` or `datasource_read`) has no input items to batch. It runs in two phases, both as Ray tasks with the step's CPUs/GPUs:

1. one task asks the operator for its **partitions** (for `list_files`: one per top-level sub-folder, plus one for the files at the top);
2. one task per partition lists its items, **all partitions at the same time**.

*Strategy*, *Batch size*, *Max batches in flight*, *Replicas* and *Max attempts* do not apply to a source. If listing fails, the run fails (there is no retry per item: no items exist yet).

## The three strategies

The **Strategy** decides how a batch reaches your code. Pick by asking: *how expensive is it to get ready (setup), and how long does one item take?*

### ray_tasks: a fresh call per batch (the default)

```
driver ──batch 1──▶ Ray task ──▶ any free worker ──▶ process(item) × 8 ──▶ results
       ──batch 2──▶ Ray task ──▶ another worker   ──▶ ...
       (up to "Max batches in flight" at once; Ray queues the rest until CPUs are free)
```

- Every batch is an **independent Ray task**. Ray may run it on any worker, and tasks of one step spread over the whole cluster.
- Your operator object is created inside the worker process the first time it is needed, and `setup()` runs then. Ray **reuses** worker processes, so `setup()` usually runs once per process and run, not once per batch, **but this is not guaranteed**: a new process (after a crash, or when Ray starts more) runs `setup()` again. A new run always runs `setup()` again. A worker process keeps the set-up operators of at most 4 steps (`IDFP_MAX_OPERATORS`) and drops the least recently used idle one; so a process that serves more steps runs `setup()` again.
- When the step has no more work, nothing stays reserved: other steps and flows get the CPUs.
- Ray does not retry a task by itself: if it fails, the ledger decides, item by item (see *Max attempts*).
- **Concurrency** = the smaller of *Max batches in flight* and what the cluster can fit (*free CPUs ÷ CPUs per task*).

**Use it for** almost everything whose setup is cheap: reading and converting files, record operations (filter, reshape, aggregate), text cleaning, HTTP calls, database writes.

**Example:** `filter_records` on 5,000 CSV files, each a few MB: ray_tasks, batch size 16, max in flight 32, 1 CPU. That is 313 batches; on 8 CPUs, 8 run at once and 24 more wait in Ray's queue, ready to start the moment a CPU is free.

### ray_actors: long-lived workers that keep things loaded

```
first batch arrives ──▶ IDCP starts N actors (Replicas, fewer if the cluster cannot hold them all); each runs setup() ONCE (e.g. loads a 2 GB model)
driver ──batch 1──▶ actor A ──▶ process_batch(…) ──▶ results ──▶ actor A is free again
       ──batch 2──▶ actor B ──▶ …
       ──batch 3──▶ waits until A or B is free
step finished ──▶ the actors stop and give back their CPUs / GPUs (later steps can use them)
```

- IDCP starts **Replicas** actors for the step when its **first** work arrives (so GPUs are not taken while the step is idle), fewer if the cluster cannot hold them all, and gives each started actor **one batch at a time**.
- `setup()` runs **exactly once per actor**, then the actor handles batch after batch with everything still loaded.
- **Concurrency** = Replicas. *Max batches in flight* is not used.
- If an actor crashes (out of memory, lost node), the items of its batch count one failed attempt (error `worker crashed: …`) and go back to the queue if they have attempts left; IDCP replaces the actor with a new one, which runs `setup()` again.
- The CPUs/GPUs of an actor stay reserved until the step is finished, even between batches. The actors are stopped as soon as the step is finished (and when the run is paused or cancelled).
- Every actor must fit on **one** node: an actor asking for 2 GPUs needs a node with 2 free GPUs.

**Use it for** steps whose setup is expensive: ML models (embedding, OCR, classification, LLMs on your own GPUs), big lookup tables loaded into memory, connection pools that are slow to open.

**Example:** an embedding model on 2 GPUs: ray_actors, replicas 2, GPUs per task 1, batch size 64, operator uses `process_batch`. Each GPU loads the model once and then embeds 64 chunks per call.

**Why not always actors?** They hold their CPUs/GPUs until the step is finished, even when idle, and parallelism is fixed at *Replicas*. For cheap steps, tasks spread better and free the cluster sooner.

**Pitfall:** replicas 4 with 1 GPU each on a cluster that has 2 GPUs. IDCP starts only as many actors as the nodes can hold (here 2) and logs "ray_actors: only 2 of 4 replicas could start (not enough CPUs/GPUs on the cluster); lower Replicas or the CPUs per replica". The step then runs with those 2: an actor gets batches only once it has started. An actor that has not started after 120 s (`IDFP_ACTOR_START_SECONDS`; 600 s for steps with **Requirements**), counted while no other step of the run uses the cluster, is given up. If none started at all, the step's items fail with that message instead of the run hanging. Set *Replicas* × *GPUs per task* (and × *CPUs per task*) to no more than the cluster really has free.

### local: inside the run's driver, without Ray

```
driver ──batch──▶ a thread inside the driver process (4 threads: IDFP_LOCAL_WORKERS) ──▶ process(item) …
```

- Batches run in a small thread pool **inside the driver**: no Ray, no workers, no scheduling. The driver runs on the head node.
- The pool has 4 threads (an admin can change this with the environment variable `IDFP_LOCAL_WORKERS`), **shared by all `local` steps of the run**. So at most 4 batches run at once, whatever *Max batches in flight* says (that setting only limits how many wait in the pool's queue).
- *CPUs/GPUs per task* and *Replicas* are ignored: nothing is reserved.
- Nothing is spread over the cluster; a heavy step here slows the whole run's driver, and a step that crashes the process (out of memory) stops the driver. IDCP then starts a new driver, and the run continues where it stopped.

**Use it for** tiny steps where starting Ray tasks costs more than the work (adding a field to a handful of items), and for **debugging**: errors and logs show up in the run's log directly.

### Which one?

| Question | Answer → strategy |
|---|---|
| Does `setup()` take seconds or more (model, big table)? | yes → **ray_actors** |
| Does it need a GPU? | yes → **ray_actors** (usually) |
| Is each item quick and setup cheap? | yes → **ray_tasks** |
| Is the whole step tiny, or are you debugging? | yes → **local** |
| Not sure? | **ray_tasks** |

Side by side:

| | ray_tasks | ray_actors | local |
|---|---|---|---|
| where the code runs | any worker, per batch | N fixed actors on workers | the driver (head node) |
| `setup()` runs | about once per worker process and run* | once per actor | once per run |
| batches at once | min(*Max in flight*, free CPUs ÷ CPUs per task) | *Replicas* | min(4 threads, *Max in flight*) |
| resources reserved | while a batch runs | from the first batch until the step is finished | none |
| good for | most steps | models, GPUs, slow setup | tiny steps, debugging |

\* A worker process keeps the set-up operators of at most 4 steps (`IDFP_MAX_OPERATORS`), dropping the least recently used idle one; a process serving more steps runs `setup()` again.

## The other settings, with examples

### Batch size

Items per task or actor call. Default **8**; for **merge** and **aggregate** steps the default is **1** (each of their items is already a whole group).

- Small (1–4): each item is big or slow (a 500-page PDF, a 2 GB file). A failure redoes little; work spreads evenly.
- Large (32–256): each item is quick, or the operator uses `process_batch` (a model scores 64 texts in one call much faster than 64 single calls).
- The ledger still tracks every **item**: if one item of a batch fails, only that item is retried. With `process_batch`, a failing call is repeated **one item at a time**, so the good items still succeed and only the bad one fails (this costs one extra call per item, so a batch that fails often is slow).
- Too big hurts: a batch of 256 big files must fit in one worker's memory at once, and the last batch of a step may keep one worker busy while the others are idle.

**Rule of thumb:** aim for a batch that takes **5 to 60 seconds**. 2 s per item → batch size 4–16. 20 ms per item → batch size 256.

### Max batches in flight

For `ray_tasks` (and `local`): how many batches of this step may be on the cluster at once. Default **16**.

- It is a **limit**, not a target: with 8 free CPUs, max in flight 16 runs 8 and keeps 8 ready in Ray's queue (so no CPU waits for the driver).
- Raise it when the cluster is bigger: with 40 CPUs, 16 in flight leaves 24 CPUs idle. Set it to about **2 × the CPUs** you want this step to use.
- Lower it to protect something outside: a database, an API with a rate limit.
- Example: a step writes to a database that allows 10 connections. Batch size 200, max in flight **4**: at most 4 writers at once, 800 rows in progress.
- Example: an API allows 5 requests per second and one item takes about 1 s: max in flight **5**, batch size 1.

### Replicas

For `ray_actors`: how many actors. Default **1**. Usually = the number of GPUs you want busy, or for CPU models 2–8.

- Each replica reserves *CPUs per task* and *GPUs per task* for the whole step: replicas 4 × 2 CPUs = 8 CPUs, all of a 2-worker local cluster.
- Each replica loads its own copy of whatever `setup()` loads: 4 replicas of a 3 GB model need 12 GB of memory across the nodes.

### Max attempts per item

How often an item is tried before it is marked `failed`. Default **3**.

- A failed attempt puts the item straight back to `pending`; it is tried again at once (there is no waiting time between attempts), possibly on another worker.
- What counts as an attempt: an exception in your code for that item, an input it could not read, a `setup()` that failed (the whole batch fails), a worker that crashed (every item of its batch).
- What does **not** count: a pause or cancel (in-flight items go back without using an attempt).
- Raise it for flaky networks (5); lower it to 1 for steps whose failures are always real (bad input data): retrying bad data wastes time.
- After the last attempt the item is `failed`; the items that depend on it become `upstream_failed`. **Retry failed items** on the run page gives failed items a fresh set of attempts (for example after you fixed a data source).
- Whether failed items fail the whole run is set per flow: **Tolerated failed items** in Flow settings (see [Building flows](/docs/building-flows)).

### CPUs and GPUs per task

What each task or actor **reserves** on a node. Defaults: what the operator declares in its `resources`, else **1 CPU** and **0 GPUs**. The grey value in the field shows the operator's own value; a value you type wins.

- Ray only places a task where that much is free. A request that no single node of the cluster can satisfy is **refused when the run starts** ("asks for 1 CPU, 1 GPU, but no node of the cluster has that much"); otherwise it would wait forever. In the local setup, a worker has 4 CPUs and no GPU: *CPUs per task* 6 or *GPUs per task* 1 never runs there.
- Ask for 2–4 CPUs only if your code really uses several cores (a multi-threaded library). Otherwise 1.
- Fractions are allowed: 0.5 CPU lets two tasks share one CPU (good for steps that mostly wait on the network).
- GPUs: 1 = a whole GPU; 0.5 lets two small models share one GPU.
- These are **reservations, not limits**: Ray does not stop a task from using more. Ask for what you actually use, or the node gets overloaded.
- `local` steps ignore them.
- **GPU steps need GPU workers that run the GPU image** `idcp-ray-gpu-ocrfix:1.3.1` (one image for the head and the workers, for all GPU flows, the ocrfix flows included; use it on the head too; the CPU image `idcp-ray` has no PyTorch or CUDA). They have PyTorch with CUDA, sentence-transformers and transformers, so operators like `text_embed` need no install on the nodes (the operator page shows *image* in the requirements check). Start each GPU machine with `--gpus all` and `NUM_GPUS` (install/ray-cluster.md, steps 6b and 7b). Each GPU is offered as 1; Ray runs a step that asks for 1 GPU only on a machine with a free GPU. With 4 GPUs and *Replicas* 4, each GPU gets one actor.
- **Models** come from IDCP storage: put the model's folder in, e.g., `cold:/models/<name>`, and give the operator `idfp://cold/models/<name>`. The operator copies it once to each machine's model cache (`idfp.models.local_model`) and reuses it in later runs; no machine downloads anything from the internet.

Example on the local cluster (8 CPUs), `ray_tasks`, max in flight 16:

| CPUs per task | batches at once |
|---|---|
| 0.5 | 16 (limited by max in flight) |
| 1 | 8 |
| 2 | 4 |
| 4 | 2 |
| 6 | 0: refused when the run starts (no worker has 6 CPUs) |

### Memory

Memory can be reserved in bytes, in the operator's `resources` (`{"memory": 4_000_000_000}`) or in the flow's YAML on the step (`resources: {memory: 4000000000}`); the editor has no field for it. Ray then places the task only on a node with that much memory not yet reserved. Useful for big-memory steps, so that Ray does not put three 6 GB tasks on one 16 GB node.

### GPU memory

Ray counts GPUs, not their memory. If a GPU machine is also used by programs outside IDCP (someone's training job, another vLLM), Ray still hands its GPU to a step, and the step's model then runs out of memory halfway, with a long CUDA error.

**GPU memory per task (GB)** (`resources.gpu_memory_gb`) prevents that. Before the step's `setup()` (before the model loads), the worker reads with `nvidia-smi` how much memory is free on the GPU Ray gave it. Programs outside Ray count too. If less is free than the step needs, the model is not loaded and the step's items fail at once with a clear message, for example:

> GPU 0 (RTX 4090) on 10.0.0.3 has 4.1 GB free of 24.0 GB, but the step needs 16 GB (resources.gpu_memory_gb). Another program is using this GPU: run again when it is free, or lower GPU memory

- Set it in the step's **Execution** settings, or in YAML: `resources: {num_gpus: 1, gpu_memory_gb: 16}`. An operator can declare it in its own `resources`.
- Only steps that reserve a GPU (*GPUs per task* above 0) are checked. Empty: no check (as before).
- It is checked when the operator is set up: once per worker process, and with `ray_actors` once per replica. While the GPU is still short, each new batch checks again, so the step can go on once the other program is done. Items that failed meanwhile can be run again with **Retry failed items**.
- It is a **check, not a reservation**: Ray does not keep the memory free for the step. Two GPU steps that start at the same moment on the same GPU can both pass.
- A run is **refused when it starts** only if no GPU of the cluster has that much memory in total ("asks for 40 GB of GPU memory, but the largest GPU of the cluster has 24.0 GB"). Free memory changes all the time, so it is not judged at run start.
- How much to ask for: the model's size plus some room for the batch. The Dashboard's cluster page shows each GPU's memory use now.
- If a worker cannot run `nvidia-smi`, the check is skipped with a warning in the worker log.

### Item cache

*default*, *on*, *off*. The default is **on**, unless the operator declares `deterministic = False` (then it is off, and the field says so).

- On: an item whose input, operator version and parameters did not change reuses its earlier output (status `reused`) and does not run at all. See [Concepts](/docs/concepts) for what exactly makes the cache key.
- Off: every item is computed again in every run.
- Turn it **on** for a non-deterministic operator only if you accept old results (an LLM answer from last week).
- Turn it **off** when the step reads something the cache cannot see: a step that calls an API whose answers change while its input file stays the same.
- For one run only, the run dialog can ignore the cache without changing the flow: **Recompute from** a step (that step and everything after it), or **Cache: ignore the cache for every step**. On the run page, **Re-run → recompute from step…** does the same.

### Packages the operator needs

An operator (or an inline step) can list extra Python packages (*requirements*; how to write them and what the check
at publish says: [Writing operators](/docs/writing-operators)).

- When the **worker image already has** every package in a version that fits, nothing is installed: the step starts
  at once.
- Otherwise IDCP asks Ray to install them in a **separate environment** for that step. The **first** batch on each
  worker waits while they install (seconds to minutes); later batches and runs reuse the environment. A new worker
  that joins later installs them the first time it gets that step: nobody has to install anything on the nodes.
- `local` steps do not install requirements: the packages must already be in the driver's image.

Do not `pip install` into a running Ray container by hand: it is lost when the container is recreated, new workers do
not have it, and it can break Ray. Packages every node should always have go into the worker image (below).

#### For admins: where packages come from (the company package server)

Workers install packages with `pip`, from the package index pip is set up with on the Ray nodes. Without any setting
that is the public `pypi.org`, which a company network usually cannot reach. Point the nodes at your **company's
internal pip server** (Nexus, Artifactory, devpi, …) instead:

1. Ask the people who run it for the **pip index address** (the "simple" URL, e.g.
   `https://nexus.example.internal/repository/pypi-all/simple`), whether it needs a user name and password, and
   whether it uses `https` with a company certificate.
2. In IDCP's `.env` (next to `docker-compose.yml`) set:

   ```
   IDCP_PIP_INDEX_URL=https://nexus.example.internal/repository/pypi-all/simple
   # only when the server uses plain http, or a certificate pip does not trust:
   IDCP_PIP_TRUSTED_HOST=nexus.example.internal
   ```

   With a user name and password, put them in the address: `https://user:token@nexus.example.internal/...`.
   IDCP shows the address with the password hidden.
3. Recreate the Ray containers so they get the setting:
   `docker compose up -d ray-head ray-worker --scale ray-worker=2` (add the `-f` files you start IDCP with).
4. Check: in **Operators → New operator**, write a package that is not in the image (e.g. `humanize==4.11.0`) in
   **Requirements** and press **Check**. It should show *will be installed* and, below, *from* your server's address.
   If the setting is wrong, the check says so under the table, and the packages are not checked:

   | Message | Fix |
   |---|---|
   | *… uses plain http, so pip ignores it: an admin sets IDCP_PIP_TRUSTED_HOST=…* | set `IDCP_PIP_TRUSTED_HOST` to the host name shown, then step 3 |
   | *could not reach the package index …* | wrong host name, a firewall, or the server is down: try the address in a browser on a Ray machine |
   | *… answered HTTP 404: check its address (it should end in /simple)* | the address is not the pip index: ask for the "simple" URL |
   | *… refused access (HTTP 401)* | add or correct the user name and password in the address |

   While the check cannot use the index, publishing still works (the version is marked *not checked*), but steps
   whose packages are not in the image fail when they start, because the workers cannot install them either.

On Kubernetes, set `PIP_INDEX_URL` (and `PIP_TRUSTED_HOST`) in the environment of the Ray head and worker pods
(`deploy/k8s/ray.yaml`). On machines without containers, put the same in `/etc/pip.conf` on every Ray node:

```
[global]
index-url = https://nexus.example.internal/repository/pypi-all/simple
```

**Adding packages to the worker image.** Packages many operators share, large ones (`torch`), and ones that need
Linux system libraries go into the image: add them, pinned, to `runtime/requirements-ray.txt`, then rebuild the Ray
image `idcp-ray` (`docker compose build ray-head`: the workers use the same image; or the release kit, see the install
guides) and recreate the containers. `docker compose build` downloads from the same company pip server (`IDCP_PIP_INDEX_URL` in `.env`); for
the release kit's `tools/release/build-images.sh`, set `PIP_INDEX_URL` (and `PIP_TRUSTED_HOST`) in the shell first.
Head and workers must always use the same image, because the check at publish runs on the head.

## Failures, retries and time limits

| What happens | What IDCP does |
|---|---|
| your code raises an exception for one item | that item's attempt fails; the other items of the batch are not affected |
| `setup()` raises | every item of the batch fails one attempt (with `ray_actors`, the actor is replaced and tries `setup()` again) |
| a worker process or node dies | every item of its batch fails one attempt (`worker crashed: …`); `ray_actors` get a new actor |
| the driver dies | its items stay `running` until their **lease** runs out (10 minutes by default; an admin sets `IDFP_LEASE_SECONDS`), then go back to `pending`. IDCP starts a new driver after about 2 minutes without a heartbeat, and the run continues |
| an item runs for a very long time | nothing stops it: there is **no time limit per item**. The driver keeps the item's lease alive. After 30 minutes without any finished item (Admin → Settings), the run is marked **stuck** and a notification is sent |
| you pause or cancel | in-flight items go back to `pending` without using an attempt; actors are stopped |

**Pitfall:** because there is no per-item time limit, a call that can hang (a network request) should set its own timeout in your code, for example `requests.get(url, timeout=30)`. A timeout that raises is then a normal failed attempt, retried up to *Max attempts*.

## Worked examples

All numbers assume the local cluster: 2 workers × 4 CPUs = 8 CPUs, no GPU.

**1. Convert 20,000 small JSON files to Parquet**
Quick items (about 50 ms each), cheap setup → `ray_tasks`, batch size 64, max in flight 32, 1 CPU. About 313 batches; 8 run at once on 8 CPUs, each takes about 3 s. 313 ÷ 8 ≈ 40 rounds × 3 s ≈ 2 minutes.

**2. OCR 300 scanned PDFs (30 s each)**
Slow items → `ray_tasks`, batch size 1, max in flight 16, 1 CPU (2 if the OCR library uses two cores). Each PDF is its own task; a crash redoes one PDF. With 1 CPU: 300 ÷ 8 ≈ 38 rounds × 30 s ≈ 19 minutes. With 2 CPUs per task only 4 run at once, so it is faster only if the library really becomes twice as fast with two cores.

**3. Embed 2 million text chunks on 2 GPUs**
Expensive setup, GPU → `ray_actors`, replicas 2, GPUs per task 1, batch size 128, operator with `process_batch`. Each GPU loads the model once and embeds 128 chunks per call: 2,000,000 ÷ 128 = 15,625 calls, split over 2 actors. (This needs a cluster with GPU workers: the local one has none.)

**4. Upsert 1 million rows into PostgreSQL**
Protect the database → `ray_tasks`, items as pages of 1,000 rows (1,000 items), batch size 1, max in flight 4. Four writers at once; upserts by key make retries safe.

**5. Call a rate-limited API for 10,000 records**
The API allows about 10 requests per second; one call takes about 0.5 s → `ray_tasks`, batch size 10, max in flight 2, 0.5 CPU. Each batch makes its 10 calls one after the other (5 s), two batches at once ≈ 4 calls per second, safely under the limit. Set `max_attempts` to 5 and a request timeout in the code.

**6. Add one field to 50 items, while you debug**
`local`, batch size 50. No Ray task start-up; a `print()` or error shows up in the run's **Logs** tab.

## Settings in YAML

The same settings in the flow's YAML view:

```yaml
steps:
  files:
    operator: list_files
    params: {backend: cold, prefix: scans, include: ["**/*.pdf"]}
  ocr:
    operator: pdf_text
    inputs: [files]
    strategy: ray_tasks
    batch_size: 1
    max_in_flight: 16
    max_attempts: 2
    resources: {num_cpus: 2, memory: 4000000000}
  embed:
    operator: my_embedder          # your own operator with setup() and process_batch()
    inputs: [ocr]
    strategy: ray_actors
    replicas: 2
    batch_size: 128
    resources: {num_gpus: 1}
    cache: true
```

## Watching it run

- **Run page**: per-step counts (pending, running, done, reused, skipped, failed) on the graph; the **Items** tab lists every item with its status, **Tries** (attempts so far) and error; the **Logs** tab shows the driver's messages (for example a warning `batch: {'done': 6, 'retry': 2, 'failed': 0, 'stale': 0}` when items of a batch are retried).
- **Dashboard → Ray workers**: each node, its state, CPUs and CPU use, memory. **0 workers** means runs wait until one joins. The **Ray dashboard ↗** link opens Ray's own page.
- **Ray dashboard** (http://localhost:8266; inside Docker the head listens on port 8265, published as 8266):
  - **Cluster**: nodes and how many CPUs/GPUs are in use. All busy = the cluster is the limit.
  - **Jobs**: one job per run (the driver), named `idfp-<run id>-…`.
  - **Actors**: the actors of `ray_actors` steps (`OperatorHost`), and whether they are alive.
  - **Logs**: each worker's output, including your operator's `print()` and errors.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| The run is refused: "asks for …, but no node of the cluster has that much" | the step asks for more CPUs/GPUs/memory than any single node has (e.g. 1 GPU on a cluster without GPUs) | lower *CPUs/GPUs per task*, or add such a node |
| Items stay **pending**, nothing runs | the nodes that could run the step are busy, or such a node left the cluster after the run started | wait, or look at Dashboard → Ray workers |
| Nothing runs at all, for any flow | no live Ray worker | Dashboard → Ray workers; an admin starts workers (`docker compose up -d --scale ray-worker=2`) |
| Slow, but the cluster is mostly idle | *Max batches in flight* (or *Replicas*) too low | raise it |
| Slow, and every CPU is busy | the cluster is the limit | add workers, or lower CPUs per task if your code uses fewer |
| The first batch of a step takes minutes, later ones are quick | packages (*requirements*) are being installed on the worker | normal, once per worker |
| Items fail with "GPU 0 … has 4.1 GB free …, but the step needs 16 GB" | another program uses that GPU | wait until it is done and **Retry failed items**, or lower *GPU memory per task* if the model needs less |
| Workers die, items retry with "worker crashed" or "out of memory" | items too big for memory | smaller batch size, stream the input (`item.rows()`), reserve `memory` |
| A model loads again and again | strategy `ray_tasks` | use `ray_actors` |
| GPU step is slow | one item per call | use `process_batch` and a bigger batch size |
| A run is marked **stuck** | an item hangs (no time limit per item), or a step waits for resources it never gets | look at the running items on the run page; add a timeout in the code; cancel and fix |
| All items fail at once with the same error | `setup()` fails (bad parameter, missing file, missing package) | read the error of one failed item; fix and **Retry failed items** |
| Errors you cannot see | they are in the worker logs | open the failed item on the run page (its error), or the Ray dashboard's Logs |

## Huge data

- Read big inputs a few rows at a time (`item.rows()`) and write big tables with `flowsdk.TableWriter`: memory stays flat whatever the file size.
- Aggregates that implement `partial()` + `combine()` run in **slices** of about *Slice size* members (`part_size`, default 1,000; each slice has between half and twice that) on many workers at once, then one combine; an incremental run recomputes only changed slices. Slice size **0** runs each group in one task. The field is on the aggregate's **Inputs** tab.
- An aggregate (without slices) reads its members page by page (500 at a time), so a group of millions of items does not have to fit in memory, but it is one task on one worker.
- Keep items file- or partition-sized, not one per row: the ledger tracks every item, and millions of tiny items cost more than they do.

In v1 all flows share one cluster; separate pools (e.g. GPU nodes per team) come later.
