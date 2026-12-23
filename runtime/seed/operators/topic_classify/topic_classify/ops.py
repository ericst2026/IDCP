"""topic_tasks and topic_classify: the topic_classify program (KHI) as two IDCP operators running on Ray.

  topic_tasks     the program's make_tasks: every Parquet file under a folder is cut into tasks of whole row groups
                  (about target_rows rows each; a JSON Lines file is one task). One item per task.
  topic_classify  the program's GPU worker, one per Ray actor with one GPU: tokenizer processes, length-sorted token
                  budget batches, xformers unpadding, BF16, results copied back while the next batch runs. Each task
                  gives one Parquet file, <file>/rgAAAAA-BBBBB.parquet in the step's folder, with the same columns as
                  the program's output: the kept columns, row_idx, topic_id, topic, topic_prob, topic2_id, topic2_prob.

The data handling is the program's own code (data.py, producer.py, worker.py, model.py, metrics.py); only where the
tasks come from (IDCP items instead of Redis) and where files are read and written (IDCP storage) differ.
"""

from __future__ import annotations

import hashlib
from concurrent.futures import ThreadPoolExecutor

from flowsdk import NewItem, Operator, SourceOperator, param

from .data import file_tasks, strip_ext


def _id(*parts) -> str:
    return hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:32]


class TopicTasks(SourceOperator):
    name = "topic_tasks"
    version = "2.0.0"
    category = "source"
    description = ("List the tasks of topic_classify: each Parquet file under a folder in runs of whole row groups of "
                   "about target_rows rows (a JSON Lines file is one task). One item per task.")
    params = {
        "backend": param("cold", description="Storage backend name"),
        "prefix": param("", description="Folder inside the backend (its sub-folders too)"),
        "include": param(["**/*.parquet"], description="Glob patterns to include (** = any depth); JSON Lines too: **/*.jsonl"),
        "exclude": param([], description="Glob patterns to exclude"),
        "target_rows": param(100000, description="Rows per task (whole row groups, so a task may be a little larger)"),
        "threads": param(32, description="Files read at once (their footers only)"),
    }

    def list(self, partition, ctx):
        from idfp.storage import make_uri

        root = make_uri(self.p["backend"], self.p["prefix"].strip("/"))
        files = ctx.storage.find(root, self.p["include"], self.p["exclude"] or None)
        target = max(1, int(self.p["target_rows"]))

        def tasks(f):
            return f, file_tasks(None, f["rel"], target, storage=ctx.storage, uri=f["uri"], size=f.get("size"))

        with ThreadPoolExecutor(max(1, int(self.p["threads"]))) as pool:
            listed = list(pool.map(tasks, files))
        n = 0
        for f, ts in listed:
            for t in ts:
                n += 1
                yield NewItem(key=strip_ext(t["out"]), uri=f["uri"], meta={"task": t},
                              fingerprint=_id(f.get("fingerprint"), t["id"], target), fields={"rows": t["rows"]})
        ctx.log.info("%d tasks from %d files under %s", n, len(listed), root)


class TopicClassify(Operator):
    name = "topic_classify"
    version = "2.0.0"
    category = "models"
    description = ("Give every row of the tasks from topic_tasks its topic (top 2 of 24, WebOrganizer/TopicClassifier-NoURL) "
                   "on GPU workers: one Parquet file per task, the same as the topic_classify program writes.")
    input_kind = "file"
    output_ext = ".parquet"
    resources = {"num_gpus": 1, "num_cpus": 16}
    # the program's command-line options (worker.parse_args), with its defaults
    params = {
        "model": param("idfp://cold/models/topic-classifier-nourl",
                       description="The model folder in IDCP storage (weights, tokenizer and the model code), copied once per machine"),
        "text_col": param("text", description="The text column"),
        "keep_cols": param("id", description="Comma list of input columns copied to the output (if present)"),
        "max_len": param(512, description="Truncate documents to this many tokens (model supports up to 8192)"),
        "chars_per_token": param(10, description="Char pre-truncation = max_len * this"),
        "token_budget": param(131072, description="Max padded tokens per GPU batch"),
        "max_bs": param(4096, description="Max docs per GPU batch"),
        "attn_budget": param(1073741824, description="Max bs*L*L when xformers is unavailable"),
        "pool_size": param(16384, description="Docs tokenized + length-sorted together"),
        "tok_workers": param(6, description="Tokenizer processes per GPU"),
        "tok_threads": param(2, description="Rayon threads per tokenizer process"),
        "prefetch": param(64, description="Max batches buffered between CPU and GPU"),
        "no_mem_eff": param(False, description="Disable xformers unpadding even if available"),
        "compile": param(False, description="torch.compile the model (dynamic shapes)"),
        "save_probs": param(False, description="Also store the full 24-dim probability vector"),
        "log_every": param(30.0, description="Seconds between throughput lines in the worker log"),
        "verbose": param(False, description="A log line per task"),
    }

    def setup(self, ctx):
        from idfp.models import local_model

        from .worker import GpuWorker, parse_args

        args = parse_args(["--queue", "idcp", "--output", "idcp"])
        for k, v in self.p.items():
            setattr(args, k, v)
        args.model = local_model(ctx, self.p["model"])
        self._done: dict[str, object] = {}  # results of a batch, for its redo item by item after one task failed
        self._ctx = ctx
        self.engine = GpuWorker(args, ctx.storage.backends, self._upload, log=ctx.log.info)

    def _upload(self, task: dict, path: str):
        import pyarrow.parquet as pq
        from idfp.runtime.host import Written

        ctx = self._ctx
        rows = pq.ParquetFile(path).metadata.num_rows
        uri = ctx.output_uri(strip_ext(task["out"]), ".parquet")
        sha = ctx.storage.write_file_atomic(uri, path)
        return Written(uri=uri, sha=sha, fields={"rows": rows})

    def process_batch(self, items, ctx):
        self._ctx = ctx
        tasks = [it.meta["task"] for it in items]
        todo = [t for t in tasks if t["id"] not in self._done]
        for t, r in zip(todo, self.engine.run(todo)):
            self._done[t["id"]] = r
        results = [self._done[t["id"]] for t in tasks]
        bad = [r for r in results if isinstance(r, BaseException)]
        if bad and len(items) > 1:
            raise bad[0]  # the platform asks again item by item: the written ones come from _done, the failed run again
        for t in tasks:
            self._done.pop(t["id"], None)
        if bad:
            raise bad[0]
        return results
