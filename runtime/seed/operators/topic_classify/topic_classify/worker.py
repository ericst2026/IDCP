"""One GPU worker = one process per GPU.

    tokenizer procs (N, CPU) --mp.Queue(bounded)--> pin thread --> GPU loop --> writer thread
         pull tasks from Redis       prefetch          pinned       BF16,       parquet + ack
                                                       memory       unpadded

IDCP: the same machinery runs inside one Ray actor (GpuWorker, started once in the operator's setup): IDCP gives
the actor tasks (items), they go into the actor's own task queue instead of Redis (taskqueue.LocalTaskQueue), and
each written file is uploaded to the step's folder in IDCP storage. The pin thread, GPU loop, batching and
write_output are those of main() in topic_classify; main() itself (the command line) is left out.

The GPU loop never waits for the CPU as long as the prefetch queue is non-empty;
results are copied back asynchronously (pinned buffer + CUDA event) and
consumed one batch later so the GPU always has the next batch queued.
"""

from __future__ import annotations

import argparse
import os
import queue as pyqueue
import socket
import tempfile
import threading
import time
from dataclasses import dataclass, field

import numpy as np

from . import DEFAULT_MODEL


@dataclass
class TaskState:
    parts: list = field(default_factory=list)
    got: int = 0
    expected: int | None = None
    task: dict | None = None
    meta: object = None
    n: int = 0


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Topic-classification GPU worker (one per GPU)")
    p.add_argument("--queue", required=True, help="redis://host:6379/0 or path to tasks.jsonl (static sharding)")
    p.add_argument("--ns", default="topic", help="redis key namespace")
    p.add_argument("--output", required=True, help="output root directory (shared FS)")
    p.add_argument(
        "--data-root",
        default=None,
        help="input corpus root; task paths are relative to it (default: $DATA_ROOT, else ./data)",
    )
    p.add_argument(
        "--model",
        default=os.environ.get("TC_MODEL", DEFAULT_MODEL),
        help="local model directory from scripts/download_model.py (default: $TC_MODEL, else <repo>/model)",
    )
    p.add_argument("--text-col", default="text")
    p.add_argument("--keep-cols", default="id", help="comma list of input columns copied to the output (if present)")
    p.add_argument("--max-len", type=int, default=512, help="truncate documents to this many tokens (model supports up to 8192)")
    p.add_argument("--chars-per-token", type=int, default=10, help="char pre-truncation = max_len * this")
    p.add_argument("--token-budget", type=int, default=131072, help="max padded tokens per GPU batch")
    p.add_argument("--max-bs", type=int, default=4096, help="max docs per GPU batch")
    p.add_argument("--attn-budget", type=int, default=1 << 30, help="max bs*L*L when xformers is unavailable")
    p.add_argument("--pool-size", type=int, default=16384, help="docs tokenized + length-sorted together")
    p.add_argument("--tok-workers", type=int, default=6, help="tokenizer processes per GPU")
    p.add_argument("--tok-threads", type=int, default=2, help="rayon threads per tokenizer process")
    p.add_argument("--prefetch", type=int, default=64, help="max batches buffered between CPU and GPU")
    p.add_argument("--no-mem-eff", action="store_true", help="disable xformers unpadding even if available")
    p.add_argument("--compile", action="store_true", help="torch.compile the model (dynamic shapes)")
    p.add_argument("--save-probs", action="store_true", help="also store the full 24-dim probability vector")
    p.add_argument("--gpu", type=int, default=int(os.environ.get("LOCAL_RANK", 0)), help="local GPU index (for naming)")
    # only used for static-manifest sharding; launch_node.sh passes the real value. Default 1 so a single
    # stand-alone worker (smoke test) gets every task instead of 1/8 of them.
    p.add_argument("--gpus-per-node", type=int, default=int(os.environ.get("LOCAL_WORLD_SIZE", 1)))
    p.add_argument("--node-rank", type=int, default=int(os.environ.get("NODE_RANK", 0)))
    p.add_argument("--nnodes", type=int, default=int(os.environ.get("NNODES", 1)))
    p.add_argument("--metrics-port", type=int, default=0, help="prometheus port (0 = off)")
    p.add_argument("--log-every", type=float, default=30.0)
    p.add_argument("--verbose", action="store_true")
    return p.parse_args(argv)


def write_output(path: str, st: TaskState, labels: list[str], save_probs: bool) -> None:
    import pyarrow as pa
    import pyarrow.parquet as pq

    n, c = st.n, len(labels)
    probs = np.zeros((n, c), dtype=np.float32)
    seen = np.zeros(n, dtype=bool)
    for rows, p in st.parts:
        probs[rows] = p
        seen[rows] = True
    if not seen.all():
        raise RuntimeError(f"{st.task['id']}: {int((~seen).sum())} rows missing results")
    top2 = np.argsort(-probs, axis=1)[:, :2] if c > 1 else np.zeros((n, 2), dtype=np.int64)
    ar = np.arange(n)
    cols: dict[str, pa.Array] = {}
    if st.meta is not None:
        for name in st.meta.column_names:
            cols[name] = st.meta.column(name)
    cols["row_idx"] = pa.array(np.arange(n, dtype=np.int64) + int(st.task.get("row_offset", 0)))
    cols["topic_id"] = pa.array(top2[:, 0].astype(np.int8))
    cols["topic"] = pa.DictionaryArray.from_arrays(pa.array(top2[:, 0].astype(np.int32)), pa.array(labels))
    cols["topic_prob"] = pa.array(probs[ar, top2[:, 0]])
    cols["topic2_id"] = pa.array(top2[:, 1].astype(np.int8))
    cols["topic2_prob"] = pa.array(probs[ar, top2[:, 1]])
    if save_probs:
        cols["probs"] = pa.FixedSizeListArray.from_arrays(pa.array(probs.reshape(-1)), c)
    table = pa.table(cols)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{socket.gethostname()}.{os.getpid()}"
    pq.write_table(table, tmp, compression="zstd", row_group_size=1 << 20)
    os.replace(tmp, path)  # atomic: a visible output file is always complete


class GpuWorker:
    """IDCP: main() of topic_classify as a long-lived object. ``args`` has parse_args()'s fields; ``storage`` is the
    IDCP storage config ({backend: config}) for the tokenizer processes; ``upload(task, local_path)`` stores one
    written output and returns the step result for its item."""

    def __init__(self, args, storage: dict, upload, log=print):
        os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

        import multiprocessing as mp

        import torch
        from flowsdk import spawn_target

        from .metrics import Metrics
        from .model import load_model, resolve_model_dir, xformers_available
        from .producer import tokenizer_main

        self.args, self.upload, self.log = args, upload, log
        args.model = resolve_model_dir(args.model)  # fail fast, and give children an absolute path
        log(f"[worker] model: {args.model}")
        mem_eff = (not args.no_mem_eff) and xformers_available()
        if not mem_eff:
            log("[worker] WARNING: xformers unpadding disabled -> padded attention, much slower")

        cfg = dict(
            parent_pid=os.getpid(),
            storage=storage,
            model=args.model,
            text_col=args.text_col,
            keep_cols=[c for c in args.keep_cols.split(",") if c],
            max_len=args.max_len,
            chars_per_token=args.chars_per_token,
            token_budget=args.token_budget,
            max_bs=args.max_bs,
            attn_budget=args.attn_budget,
            pool_size=args.pool_size,
            tok_threads=args.tok_threads,
            mem_eff=mem_eff,
            gpu=args.gpu,
            verbose=args.verbose,
        )

        # 1) start CPU producers first so tokenization overlaps model loading
        ctx = mp.get_context("spawn")
        self.mpq = mpq = ctx.Queue(maxsize=args.prefetch)
        self.task_q, self.ack_q = ctx.Queue(), ctx.Queue()
        target = spawn_target(tokenizer_main)

        def start(k):
            pr = ctx.Process(target=target, args=(cfg, k, mpq, self.task_q, self.ack_q), daemon=True)
            pr.start()
            return pr

        self.procs = procs = [start(k) for k in range(args.tok_workers)]

        # 2) model
        dev = torch.device("cuda", 0)  # Ray gives the actor one GPU (CUDA_VISIBLE_DEVICES)
        torch.cuda.set_device(dev)
        torch.backends.cuda.matmul.allow_tf32 = True
        model, labels = load_model(args.model, dev, mem_eff, args.compile)
        self.labels = labels
        name = f"{socket.gethostname()}:gpu{args.gpu}"
        log(f"[{name}] model loaded, {len(labels)} labels, mem_eff={mem_eff}")

        metrics = Metrics(args.metrics_port or None, {"host": socket.gethostname(), "gpu": str(args.gpu)})
        self.metrics = metrics

        # IDCP: what happened to each task the actor was given (a task id -> its result or error)
        self.lock = threading.Lock()
        self.waiting: dict[str, threading.Event] = {}
        self.results: dict[str, object] = {}
        self.claimed: dict[int, str] = {}  # tokenizer process -> the task it took last
        self.ended: set[str] = set()  # tasks whose tokenizer process has sent all their batches (or aborted)

        def settle(tid: str, result) -> None:
            with self.lock:
                self.results[tid] = result
                ev = self.waiting.get(tid)
            if ev is not None:
                ev.set()

        self.settle = settle

        def ack_loop():  # IDCP: the tokenizer processes' claim / fail calls
            while True:
                kind, tid, x = self.ack_q.get()
                if kind == "claimed":
                    self.claimed[x] = tid
                elif kind == "fail":
                    settle(tid, RuntimeError(x))
                elif kind == "complete":
                    self.claimed.pop(x, None)

        # 3) pin thread: mp.Queue -> pinned host tensors
        tq: pyqueue.Queue = pyqueue.Queue(maxsize=8)

        def pin_loop():
            # IDCP: runs as long as the actor; a tokenizer process that dies fails the task it was reading and is
            # started again (the original requeued its Redis lease and went on with one process fewer)
            while True:
                try:
                    msg = mpq.get(timeout=5)
                except pyqueue.Empty:
                    for k, pr in enumerate(procs):
                        if pr.exitcode is not None:
                            tid = self.claimed.pop(k, None)
                            log(f"[{name}] tokenizer {k} died (exit {pr.exitcode}); started again")
                            if tid is not None and tid not in self.ended and tid not in self.results:
                                tq.put(("abort", tid))
                                settle(tid, RuntimeError(f"tokenizer process died (exit {pr.exitcode})"))
                            procs[k] = start(k)
                    continue
                if msg[0] == "worker_done":
                    continue
                if msg[0] == "batch":
                    _, tid, rows, ids, lens = msg
                    msg = ("batch", tid, rows, torch.from_numpy(ids).pin_memory(), torch.from_numpy(lens).pin_memory())
                elif msg[0] in ("end", "abort"):
                    self.ended.add(msg[1]["id"] if msg[0] == "end" else msg[1])
                tq.put(msg)

        # 4) writer thread: assemble + write parquet + ack
        wq: pyqueue.Queue = pyqueue.Queue(maxsize=32)
        tmpdir = tempfile.mkdtemp(prefix="topic-classify-")

        def writer_loop():
            while True:
                st = wq.get()
                if st is None:
                    return
                tid = st.task["id"]
                try:
                    path = os.path.join(tmpdir, st.task["out"])
                    write_output(path, st, labels, args.save_probs)
                    try:
                        settle(tid, self.upload(st.task, path))  # IDCP: store it in the step's folder
                    finally:
                        os.remove(path)
                    metrics.task_done()
                except Exception as e:  # noqa: BLE001
                    log(f"[{name}] write failed {tid}: {e!r}")
                    settle(tid, e)

        states: dict[str, TaskState] = {}

        def maybe_complete(tid: str) -> None:
            st = states.get(tid)
            if st is not None and st.expected is not None and st.got == st.expected:
                del states[tid]
                wq.put(st)

        def finalize(prev) -> None:
            tid, rows, out, ev, _msg = prev
            ev.synchronize()
            st = states.get(tid)
            if st is None:  # task aborted
                return
            st.parts.append((rows, out.numpy().copy()))
            st.got += 1
            maybe_complete(tid)

        # 5) GPU loop
        def gpu_loop():
            arange_cache = torch.arange(args.max_len + 64, device=dev)
            prev = None
            waited, t_last = 0.0, time.time()
            torch.cuda.set_device(dev)
            with torch.inference_mode():
                while True:
                    t0 = time.time()
                    try:  # IDCP: the actor lives on between tasks: with no next batch, finish the one in flight
                        msg = tq.get(timeout=0.05 if prev is not None else 1.0)
                    except pyqueue.Empty:
                        msg = "idle"
                    waited += time.time() - t0
                    if msg == "idle":
                        if prev is not None:
                            finalize(prev)
                            prev = None
                        continue
                    kind = msg[0]
                    if kind == "batch":
                        _, tid, rows, ids_cpu, lens_cpu = msg
                        if tid not in states and tid in self.results:  # IDCP: already failed (aborted)
                            continue
                        states.setdefault(tid, TaskState())
                        try:
                            ids = ids_cpu.to(dev, non_blocking=True).long()
                            lens = lens_cpu.to(dev, non_blocking=True)
                            bs, seq = ids.shape
                            mask = (arange_cache[:seq][None, :] < lens[:, None]).to(torch.long)
                            logits = model(input_ids=ids, attention_mask=mask).logits
                            probs = torch.softmax(logits.float(), dim=-1)
                            out = torch.empty(probs.shape, dtype=torch.float32, pin_memory=True)
                            out.copy_(probs, non_blocking=True)
                            ev = torch.cuda.Event()
                            ev.record()
                        except Exception as e:  # noqa: BLE001 - IDCP: fail this task, keep the actor
                            log(f"[{name}] batch failed {tid}: {e!r}")
                            states.pop(tid, None)
                            settle(tid, e)
                            continue
                        if prev is not None:
                            finalize(prev)  # overlaps with the batch just launched
                        prev = (tid, rows, out, ev, msg)  # keep msg alive until the H2D copy is done
                        metrics.batch(bs, int(lens_cpu.sum()), bs * seq)
                    elif kind == "end":
                        _, task, nb, meta, n = msg
                        if task["id"] not in states and task["id"] in self.results:
                            continue
                        st = states.setdefault(task["id"], TaskState())
                        st.task, st.expected, st.meta, st.n = task, nb, meta, n
                        maybe_complete(task["id"])
                    elif kind == "abort":
                        states.pop(msg[1], None)

                    now = time.time()
                    if now - t_last >= args.log_every:
                        busy = 1.0 - waited / (now - t_last)
                        metrics.gauges(tq.qsize() + mpq.qsize(), busy)
                        log(metrics.report(f"[{name}]", mpq.qsize(), busy))
                        waited, t_last = 0.0, now

        for fn in (ack_loop, pin_loop, writer_loop, gpu_loop):
            threading.Thread(target=fn, daemon=True).start()

    def run(self, tasks: list[dict]) -> list:
        """IDCP: put the tasks in the queue and wait until each is written (its upload result) or failed (an
        exception). The tokenizer processes take them in this order, as from Redis."""
        events = {}
        with self.lock:
            for t in tasks:
                self.results.pop(t["id"], None)
                self.ended.discard(t["id"])
                events[t["id"]] = self.waiting[t["id"]] = threading.Event()
        for t in tasks:
            self.task_q.put(t)
        for ev in events.values():
            ev.wait()
        with self.lock:
            out = [self.results.pop(t["id"]) for t in tasks]
            for t in tasks:
                self.waiting.pop(t["id"], None)
        return out

    def report(self, prefix: str = "FINISHED") -> str:
        return self.metrics.report(prefix, 0, 0.0)
