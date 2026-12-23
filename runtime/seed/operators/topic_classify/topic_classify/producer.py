"""CPU tokenization workers. (From topic_classify. In IDCP the tasks come from the GPU actor's own queue instead of
Redis, and the shards are read through IDCP storage; tokenizing and batching are unchanged.)

Each GPU worker spawns N of these. Each one independently *pulls* tasks from
the task queue, reads the shard, tokenizes with the Rust fast tokenizer
(``encode_batch`` -> multi-threaded, no Python per-token loop), sorts by length
(length bucketing) and cuts token-budget batches (dynamic batching), then pushes
ready-to-copy int32 arrays into a bounded multiprocessing queue (prefetch +
backpressure) consumed by the GPU process.

Messages sent to the GPU process:
  ("batch", task_id, row_idx[int32], input_ids[int32 B x L], lengths[int32 B])
  ("end",   task, n_batches, passthrough_table, n_rows)
  ("abort", task_id)
  ("worker_done", wid)
"""

from __future__ import annotations

import os
import signal
import socket
import sys
import time
import traceback

import numpy as np


def _round_up(x: int, m: int) -> int:
    return (x + m - 1) // m * m


def make_batches(lens: np.ndarray, token_budget: int, max_bs: int, attn_budget: int | None, pad_multiple: int = 8):
    """Length-sorted greedy batching. Yields (indices, padded_len)."""
    order = np.argsort(-lens, kind="stable")
    i, n = 0, len(order)
    while i < n:
        lp = _round_up(int(lens[order[i]]), pad_multiple)  # longest in batch (sorted desc)
        bs = max(1, token_budget // lp)
        if attn_budget:
            bs = min(bs, max(1, attn_budget // (lp * lp)))
        bs = min(bs, max_bs, n - i)
        yield order[i : i + bs], lp
        i += bs


def die_with_parent(parent_pid: int | None) -> None:
    """Exit when the GPU worker exits, however it exits (SIGTERM, SIGKILL, OOM killer, crash).

    Without Slurm nothing kills a job's whole process tree, and multiprocessing only stops
    daemon children on a *clean* interpreter exit -- otherwise every tokenizer process would
    stay behind as an orphan holding several GB of RAM and a CPU core.
    """
    if sys.platform.startswith("linux"):
        try:
            import ctypes

            ctypes.CDLL("libc.so.6", use_errno=True).prctl(1, signal.SIGTERM)  # 1 = PR_SET_PDEATHSIG
        except Exception:  # noqa: BLE001
            pass
    if parent_pid and os.getppid() != parent_pid:  # parent already died before prctl took effect
        os._exit(1)


def tokenizer_main(cfg: dict, wid: int, out_q, task_q=None, ack_q=None) -> None:
    die_with_parent(cfg.get("parent_pid"))
    os.environ["RAYON_NUM_THREADS"] = str(cfg["tok_threads"])
    os.environ["TOKENIZERS_PARALLELISM"] = "true"
    os.environ.setdefault("OMP_NUM_THREADS", "1")

    from .data import read_task
    from .model import load_tokenizer
    from .taskqueue import LocalTaskQueue

    tok = load_tokenizer(cfg["model"])
    backend = tok.backend_tokenizer
    backend.no_padding()
    backend.enable_truncation(max_length=cfg["max_len"])
    pad_id = tok.pad_token_id if tok.pad_token_id is not None else 0

    queue = LocalTaskQueue(task_q, ack_q, wid)  # IDCP: tasks from the GPU actor (was Redis / a static manifest)
    storage = None
    if cfg.get("storage"):  # IDCP: read the shards through IDCP storage
        from idfp.storage import Storage

        storage = Storage(cfg["storage"])
    worker = f"{socket.gethostname()}:gpu{cfg['gpu']}:tok{wid}"

    text_col = cfg["text_col"]
    keep_cols = cfg["keep_cols"]
    columns = [text_col] + [c for c in keep_cols if c != text_col]
    max_chars = cfg["max_len"] * cfg["chars_per_token"]
    pool = cfg["pool_size"]
    attn_budget = None if cfg["mem_eff"] else cfg["attn_budget"]

    while True:
        task = queue.claim(worker)
        if task is None:
            break
        # IDCP: no "output exists -> skip" here; the run's cache decides which tasks run
        tid = task["id"]
        try:
            t0 = time.time()
            tbl = read_task(task, columns, cfg.get("data_root"), storage)
            if text_col not in tbl.column_names:
                raise KeyError(f"text column {text_col!r} not in {tbl.column_names}")
            n = tbl.num_rows
            text = tbl.column(text_col)
            nb = 0
            for start in range(0, n, pool):
                texts = text.slice(start, pool).to_pylist()
                # cheap char-level pre-truncation: avoids tokenizing text that will be cut anyway
                texts = [t[:max_chars] if t else "" for t in texts]
                encs = backend.encode_batch(texts)
                lens = np.fromiter((len(e.ids) for e in encs), dtype=np.int32, count=len(encs))
                for idx, lp in make_batches(lens, cfg["token_budget"], cfg["max_bs"], attn_budget):
                    ids = np.full((len(idx), lp), pad_id, dtype=np.int32)
                    for r, j in enumerate(idx):
                        e = encs[j].ids
                        ids[r, : len(e)] = e
                    out_q.put(("batch", tid, (idx + start).astype(np.int32), ids, lens[idx]))
                    nb += 1
                del encs, texts
            passthrough = tbl.select([c for c in keep_cols if c in tbl.column_names]) if keep_cols else None
            out_q.put(("end", task, nb, passthrough, n))
            if cfg["verbose"]:
                print(f"[{worker}] {tid}: {n} docs, {nb} batches, {time.time() - t0:.1f}s", flush=True)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            out_q.put(("abort", tid))
            queue.fail(tid, f"{worker}: {e!r}")
    out_q.put(("worker_done", wid))
