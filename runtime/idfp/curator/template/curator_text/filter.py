"""curator_text_filter: NeMo Curator's text filters (imported into _curator/) on the rows of a table.

Each filter scores a row's text and decides keep or drop, exactly as in NeMo Curator (score_document /
keep_document). Several filters run in one pass, in the order given; a row is dropped by the first filter
that rejects it. Tables of any size: rows are streamed.
"""

from __future__ import annotations

import hashlib
import os
import shutil

from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, iter_rows

from ._curator import FILTER_MODULES, DocumentFilter
from ._support import load_classes, unavailable

FILTERS, _MISSING = load_classes(__package__, FILTER_MODULES, DocumentFilter)


def _local_model(args: dict, ctx) -> dict:
    """Files a filter needs, from platform storage, copied once to the worker's disk: model_path (a file, e.g.
    idfp://cold/models/lid.176.bin), hf_model_name (TokenCountFilter: a tokenizer folder) and cache_dir
    (HistogramFilter: a folder that holds histograms/)."""
    from idfp.models import local_model

    args = dict(args)
    for key in ("hf_model_name", "cache_dir"):  # folders
        if str(args.get(key) or "").startswith("idfp://"):
            args[key] = local_model(ctx, args[key])
    path = str(args.get("model_path") or "")
    if not path.startswith("idfp://"):
        return args
    cache = os.path.join(os.environ.get("IDFP_CACHE_DIR", "/tmp/idfp"), "models")
    os.makedirs(cache, exist_ok=True)
    local = os.path.join(cache, hashlib.sha256(path.encode()).hexdigest()[:16] + "-" + os.path.basename(path))
    if not os.path.exists(local):
        tmp = local + ".part"
        with ctx.storage.open(path, "rb") as src, open(tmp, "wb") as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
        os.replace(tmp, local)
    return {**args, "model_path": local}


def _specs(value) -> list[tuple[str, dict]]:
    """The `filters` parameter: ["WordCountFilter", {"name": "UrlsFilter", "args": {...}}, ...] -> [(name, args)]."""
    if isinstance(value, (str, dict)):
        value = [value]
    out = []
    for f in value or []:
        name, args = (f, {}) if isinstance(f, str) else (f.get("name", ""), f.get("args") or {})
        if name not in FILTERS:
            raise ValueError(unavailable("curator_text_filter", "filter", name, FILTERS, _MISSING))
        out.append((name, args))
    if not out:
        raise ValueError("curator_text_filter: set `filters`, e.g. [\"WordCountFilter\"]")
    return out


def _score(value):
    """A score as a table value: numbers stay numbers; anything else (lists) becomes text."""
    return value if isinstance(value, (int, float, bool)) or value is None else str(value)


class CuratorFilter(Operator):
    name = "curator_text_filter"
    version = "__VERSION__"
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"
    description = "NeMo Curator heuristic text filters (word count, repetition, symbols, URLs, ...) on the rows of a table."
    params = {
        "filters": param(["WordCountFilter"], description='Filters in order: names, or {"name": ..., "args": {...}} (see the operator description for the list)'),
        "text_field": param("text", description="The column holding the text"),
        "mode": param("drop", description="drop: remove rejected rows; annotate: keep every row, add the scores and a `kept` column", enum=["drop", "annotate"]),
        "add_scores": param(False, description="Also add each filter's score as a column <filter>_score (always on in annotate mode)"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def setup(self, ctx):
        self.filters = []
        for name, args in _specs(self.p["filters"]):
            args = _local_model(args, ctx)
            if name == "HistogramFilter" and args.get("cache_dir") and not os.path.isdir(os.path.join(args["cache_dir"], "histograms")):
                raise FileNotFoundError(
                    f"HistogramFilter: no histograms/ folder in cache_dir {args['cache_dir']}: put the unpacked "
                    "histograms.tar.gz (a folder histograms/) into a storage folder and give it as cache_dir, "
                    "e.g. idfp://cold/models/curator-histograms")
            try:
                f = FILTERS[name](**args)
            except Exception as exc:  # noqa: BLE001
                if name == "HistogramFilter" and "requests" in type(exc).__module__:
                    raise RuntimeError(
                        f"HistogramFilter could not download its histogram files ({exc}): the workers have no internet. "
                        "Put the unpacked histograms.tar.gz (a folder histograms/) into a storage folder and give it "
                        "as cache_dir, e.g. idfp://cold/models/curator-histograms") from exc
                raise
            if hasattr(f, "load_model"):
                f.load_model()  # fastText filters load their model once per worker
            if hasattr(f, "load_tokenizer"):
                try:
                    f.load_tokenizer()  # TokenCountFilter: its tokenizer, from the local folder (never downloaded)
                except OSError as exc:
                    raise RuntimeError(
                        f"{name}: no tokenizer at hf_model_name {args.get('hf_model_name')!r} on this worker ({exc}). "
                        "Give the tokenizer's folder in IDCP storage, e.g. idfp://cold/models/Qwen3-8B "
                        "(the workers do not download from Hugging Face)") from exc
            self.filters.append((name, f))

    def process(self, item, ctx):
        field = self.p["text_field"]
        annotate = self.p["mode"] == "annotate"
        scores_too = annotate or bool(self.p["add_scores"])
        counts = {"rows": 0, "dropped": 0, **{f"dropped_{name}": 0 for name, _ in self.filters}}

        def rows():
            for r in iter_rows(item, ctx):
                counts["rows"] += 1
                text = r.get(field)
                text = "" if text is None else str(text)
                rejected_by = None
                for name, f in self.filters:
                    score = f.score_document(text)
                    if scores_too:
                        r[f"{name}_score"] = _score(score)
                    if not f.keep_document(score):
                        rejected_by = rejected_by or name  # the first filter that rejects it
                        if not annotate:
                            break  # dropped: the later filters need not run
                if rejected_by:
                    counts["dropped"] += 1
                    counts[f"dropped_{rejected_by}"] += 1
                if annotate:
                    r["kept"] = rejected_by is None
                    r["rejected_by"] = rejected_by or ""
                    yield r
                elif rejected_by is None:
                    yield r

        fmt = self.p["format"]
        w = TableWriter(fmt)
        try:
            w.write_all(rows())
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **counts)
