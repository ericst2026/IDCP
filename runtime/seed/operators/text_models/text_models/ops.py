"""text_models: model operators for a text field of table rows, made for GPU workers (they also run on the CPU).

  text_embed      each row gets a vector of its text (sentence-transformers model)
  text_classify   each row gets a classifier's label and score (Hugging Face sequence-classification model)
  semantic_dedup  rows whose vectors are nearly the same as an earlier row's are removed (or marked), across all items

The model is a folder in IDCP storage (idfp://cold/models/<name>): each worker machine copies it once into its model
cache (idfp.models.local_model), so the workers need no internet. Run the model steps with strategy ray_actors and
1 GPU per task: each actor loads the model once and keeps it on its GPU for every batch of the step.
"""

from __future__ import annotations

import json
import math

from flowsdk import Operator, param
from idfp.records import EXT, SPILL_EXT, RowSpill, TableWriter, get_path, iter_rows, read_spill

FORMATS = ["parquet", "jsonl", "json", "csv"]


class _Rows(Operator):
    """Table in, table out: the item's rows are streamed, never all in memory.
    IDCP reads an operator's settings from its own class body, so each operator below declares them itself."""

    def rows(self, item, ctx):
        return iter_rows(item, ctx)

    def emit(self, item, ctx, rows, fields):
        fmt = self.p["format"]
        w = TableWriter(fmt)
        try:
            w.write_all(rows)
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **fields())

    def chunks(self, item, ctx, size: int):
        """The rows in lists of `size` (what one model call gets)."""
        buf: list[dict] = []
        for r in self.rows(item, ctx):
            buf.append(r)
            if len(buf) >= size:
                yield buf
                buf = []
        if buf:
            yield buf

    def texts(self, rows: list[dict]) -> list[str]:
        field = self.p["field"]
        out = []
        for r in rows:
            v = get_path(r, field)
            out.append("" if v is None else v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, default=str))
        return out


class TextEmbed(_Rows):
    name = "text_embed"
    version = "1.0.2"
    description = "Add an embedding vector of a text field to each row (sentence-transformers model, GPU). Model: idfp://cold/models/all-MiniLM-L6-v2 in IDCP storage by default (the model parameter); each Ray worker copies it once into its model cache."
    category = "model"
    input_kind = "file"
    output_ext = ".parquet"
    resources = {"num_gpus": 1}
    params = {
        "field": param("text", description="The text field of each row (a dotted path for nested fields)"),
        "model": param("idfp://cold/models/all-MiniLM-L6-v2",
                       description="A sentence-transformers model: its folder in IDCP storage (copied once to each worker), or a folder on the workers"),
        "output_field": param("embedding", description="The field that gets the vector (a list of numbers)"),
        "normalize": param(True, description="Vectors of length 1, so the cosine similarity of two rows is their dot product"),
        "batch_size": param(64, description="Texts per model call on the GPU (lower it if the GPU runs out of memory)"),
        "device": param("auto", description="auto: the GPU Ray gave the step, else the CPU", enum=["auto", "cuda", "cpu"]),
        "format": param("parquet", description="Output format (Parquet keeps the vectors compact)", enum=FORMATS),
    }

    def setup(self, ctx):
        from sentence_transformers import SentenceTransformer
        from idfp.models import device, local_model

        self.device = device(self.p["device"])
        self.model = SentenceTransformer(local_model(ctx, self.p["model"]), device=self.device)
        self.dim = int(self.model.get_sentence_embedding_dimension() or 0)
        ctx.log.info("text_embed: model %s on %s, %d dimensions", self.p["model"], self.device, self.dim)

    def process(self, item, ctx):
        bs = max(1, int(self.p["batch_size"]))
        out_field = self.p["output_field"]

        def rows():
            for chunk in self.chunks(item, ctx, bs * 8):
                vectors = self.model.encode(self.texts(chunk), batch_size=bs, normalize_embeddings=bool(self.p["normalize"]),
                                            convert_to_numpy=True, show_progress_bar=False)
                for r, v in zip(chunk, vectors):
                    yield {**r, out_field: [float(x) for x in v]}

        return self.emit(item, ctx, rows(), lambda: {"dim": self.dim, "device": self.device})


class TextClassify(_Rows):
    name = "text_classify"
    version = "1.0.2"
    description = "Add a classifier's label and score for a text field to each row (Hugging Face model, GPU). Model: idfp://cold/models/fineweb-edu-classifier in IDCP storage by default (the model parameter); each Ray worker copies it once into its model cache."
    category = "model"
    input_kind = "file"
    output_ext = ".parquet"
    resources = {"num_gpus": 1}
    params = {
        "field": param("text", description="The text field of each row (a dotted path for nested fields)"),
        "model": param("idfp://cold/models/fineweb-edu-classifier",
                       description="A Hugging Face sequence-classification model: its folder in IDCP storage (copied once to each worker), or a folder on the workers"),
        "label_field": param("label", description="The field that gets the label: the most likely class, or for a model with one output (a score model) the score rounded to a whole number"),
        "score_field": param("score", description="The field that gets the score: the label's probability, or a score model's value"),
        "scores_field": param("", description="If set, this field gets every class's probability ({label: probability}); empty: not written"),
        "max_length": param(512, description="Longer texts are cut to this many tokens"),
        "batch_size": param(32, description="Texts per model call on the GPU (lower it if the GPU runs out of memory)"),
        "device": param("auto", description="auto: the GPU Ray gave the step, else the CPU", enum=["auto", "cuda", "cpu"]),
        "format": param("parquet", description="Output format", enum=FORMATS),
    }

    def setup(self, ctx):
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer
        from idfp.models import device, local_model

        path = local_model(ctx, self.p["model"])
        self.device = device(self.p["device"])
        self.tokenizer = AutoTokenizer.from_pretrained(path)
        dtype = torch.float16 if self.device.startswith("cuda") else torch.float32
        self.model = AutoModelForSequenceClassification.from_pretrained(path, torch_dtype=dtype).to(self.device).eval()
        self.labels = {int(k): str(v) for k, v in (self.model.config.id2label or {}).items()}
        self.regression = int(self.model.config.num_labels) == 1
        self.torch = torch
        ctx.log.info("text_classify: model %s on %s, %s", self.p["model"], self.device,
                     "one score" if self.regression else f"{len(self.labels)} classes")

    def predict(self, texts: list[str]) -> list[tuple]:
        torch = self.torch
        enc = self.tokenizer(texts, padding=True, truncation=True, max_length=int(self.p["max_length"]), return_tensors="pt")
        enc = {k: v.to(self.device) for k, v in enc.items()}
        with torch.inference_mode():
            logits = self.model(**enc).logits.float()
        if self.regression:
            return [(round(s), s, None) for s in logits[:, 0].tolist()]
        probs = torch.softmax(logits, dim=-1)
        best = probs.argmax(dim=-1).tolist()
        out = []
        for i, b in enumerate(best):
            row = probs[i].tolist()
            out.append((self.labels.get(b, str(b)), row[b], {self.labels.get(j, str(j)): p for j, p in enumerate(row)}))
        return out

    def process(self, item, ctx):
        bs = max(1, int(self.p["batch_size"]))
        lf, sf, allf = self.p["label_field"], self.p["score_field"], self.p["scores_field"]

        def rows():
            for chunk in self.chunks(item, ctx, bs):
                for r, (label, score, scores) in zip(chunk, self.predict(self.texts(chunk))):
                    row = {**r}
                    if lf:
                        row[lf] = label
                    if sf:
                        row[sf] = float(score)
                    if allf and scores is not None:
                        row[allf] = scores
                    yield row

        return self.emit(item, ctx, rows(), lambda: {"device": self.device})


def _vector(v) -> list[float] | None:
    if isinstance(v, str):  # a vector that went through CSV comes back as JSON text
        try:
            v = json.loads(v)
        except ValueError:
            return None
    if isinstance(v, (list, tuple)) and v and all(isinstance(x, (int, float)) for x in v):
        return [float(x) for x in v]
    return None


class SemanticDedup(Operator):
    name = "semantic_dedup"
    version = "1.0.2"
    category = "model"
    description = "Remove near-duplicate rows across all items by the cosine similarity of their vectors (GPU)."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".parquet"
    resources = {"num_gpus": 1}
    params = {
        "field": param("embedding", description="The vector field (e.g. made by text_embed)"),
        "threshold": param(0.95, description="Cosine similarity from which two rows count as duplicates (1.0: only identical vectors)"),
        "action": param("drop", description="drop: keep only the first row of each group of near-duplicates; mark: keep all rows and add the two fields below", enum=["drop", "mark"]),
        "duplicate_field": param("duplicate", description="mark: true for a row that repeats an earlier one"),
        "similarity_field": param("similarity", description="mark: the highest similarity to an earlier kept row (empty: not written)"),
        "drop_vectors": param(False, description="Leave the vector field out of the output (smaller files)"),
        "block_rows": param(4096, description="Rows compared at once (lower it if the GPU runs out of memory)"),
        "device": param("auto", description="auto: the GPU Ray gave the step, else the CPU", enum=["auto", "cuda", "cpu"]),
        "format": param("parquet", description="Output format", enum=FORMATS),
    }

    def partial(self, group, ctx):
        # each slice only gathers its rows in item order; the comparison needs every row, so it happens in combine
        spill = RowSpill()
        for it in group.items():
            if it.uri:
                spill.write_all(iter_rows(it, ctx))
        return spill.store(ctx, ctx.output_uri(group.key, SPILL_EXT))

    def combine(self, parts, ctx):
        import numpy as np
        from idfp.models import device

        states = list(parts.states())
        field = self.p["field"]
        # pass 1: the vectors only (rows stay in the spill files), in the order of the rows
        vecs, missing = [], 0
        for s in states:
            for r in read_spill(s):
                v = _vector(get_path(r, field))
                if v is None:
                    missing += 1
                vecs.append(v)
        dims = {len(v) for v in vecs if v is not None}
        if len(dims) > 1:
            raise ValueError(f"{field}: the vectors have different lengths {sorted(dims)}; were they made by different models?")
        dim = dims.pop() if dims else 0
        n = len(vecs)
        matrix = np.zeros((n, dim), dtype=np.float32)
        has = np.zeros(n, dtype=bool)
        for i, v in enumerate(vecs):
            if v is not None:
                matrix[i] = v
                has[i] = True
        del vecs
        dev = device(self.p["device"])
        dup, best = _near_duplicates(matrix, has, float(self.p["threshold"]), max(64, int(self.p["block_rows"])), dev)
        ctx.log.info("semantic_dedup: %d rows, %d near-duplicates (threshold %s) on %s", n, int(dup.sum()), self.p["threshold"], dev)

        # pass 2: the rows again, written or marked
        mark = self.p["action"] == "mark"
        dfield, sfield, drop_vec = self.p["duplicate_field"], self.p["similarity_field"], bool(self.p["drop_vectors"])

        def rows():
            i = 0
            for s in states:
                for r in read_spill(s):
                    d, b = bool(dup[i]), best[i]
                    i += 1
                    if d and not mark:
                        continue
                    if drop_vec:
                        r = {k: v for k, v in r.items() if k != field}
                    if mark:
                        r = {**r, dfield: d}
                        if sfield:
                            r[sfield] = None if math.isnan(b) else round(float(b), 6)
                    yield r

        fmt = self.p["format"]
        w = TableWriter(fmt)
        try:
            w.write_all(rows())
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(parts.key, EXT[fmt]), input_rows=n, duplicates=int(dup.sum()),
                       without_vector=missing, device=dev)


def _near_duplicates(matrix, has, threshold: float, block: int, dev: str):
    """Greedy, in row order: a row is a duplicate when its similarity to an EARLIER KEPT row reaches the threshold.
    Returns (duplicate flags, each row's highest similarity to an earlier kept row: NaN for none). Rows without a
    vector are never duplicates. Vectors are normalised here, so any vectors work (not only normalised ones)."""
    import numpy as np
    import torch

    n = matrix.shape[0]
    dup = np.zeros(n, dtype=bool)
    best = np.full(n, np.nan, dtype=np.float32)
    if n == 0 or matrix.shape[1] == 0:
        return dup, best
    # float32 also on the GPU: in float16 two identical vectors may score 0.9995, and threshold 1.0 would miss them
    v = torch.nn.functional.normalize(torch.from_numpy(matrix), dim=1).to(dev)
    kept = torch.zeros(n, dtype=torch.bool, device=dev)
    valid = torch.from_numpy(has).to(dev)
    cols = max(block, 65536)
    for start in range(0, n, block):
        stop = min(start + block, n)
        x = v[start:stop]
        # 1. against every kept row before this block, in column slices (a whole row of similarities would not fit)
        top = torch.full((stop - start,), float("-inf"), device=dev)
        for c in range(0, start, cols):
            ce = min(c + cols, start)
            s = (x @ v[c:ce].T).float()
            s[:, ~kept[c:ce]] = float("-inf")
            top = torch.maximum(top, s.max(dim=1).values)
        # 2. within the block, row by row in order (who is kept depends on the rows before)
        inner = (x @ x.T).float().cpu().numpy()
        top_np = top.cpu().numpy()
        ok = has[start:stop]
        keep_here = np.zeros(stop - start, dtype=bool)
        for i in range(stop - start):
            if not ok[i]:
                continue
            earlier = inner[i, :i][keep_here[:i]]
            sim = max(top_np[i], float(earlier.max()) if earlier.size else float("-inf"))
            if sim != float("-inf"):
                best[start + i] = sim
            if sim >= threshold:
                dup[start + i] = True
            else:
                keep_here[i] = True
        kept[start:stop] = torch.from_numpy(keep_here).to(dev) & valid[start:stop]
    return dup, best
