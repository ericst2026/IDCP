"""parquet_plan and parquet_slices: list a folder of Parquet files from their footers.

Both read only each file's footer (a few KB: row count, row groups, sizes), in parallel threads, so even 10,000 files
of 10 GB are listed in seconds. Files are taken in the order of their path, so the result is the same on every run.

  parquet_plan    one item per file, with a plan for split_parquet: rows per piece, how many pieces, and the number
                  of its first piece. Every file can then be split in parallel and each piece written once under its
                  final name (part-000000.parquet, ...), numbered as one table across all files.
  parquet_slices  a virtual split: one item per run of whole row groups of about target_mb. Nothing is copied: the
                  item points at the original file, and the table operators read only its row groups.
"""

from __future__ import annotations

import hashlib
import os
from concurrent.futures import ThreadPoolExecutor

from flowsdk import NewItem, SourceOperator, param

MB = 1024 * 1024


def _id(*parts) -> str:
    return hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:32]


def _root(p: dict) -> str:
    from idfp.storage import make_uri

    return make_uri(p["backend"], p["prefix"].strip("/"))


def _footers(p: dict, ctx) -> list[dict]:
    """The files under the folder, sorted by path, with their row groups' rows and compressed bytes (footers only)."""
    import pyarrow.parquet as pq

    files = ctx.storage.find(_root(p), p["include"], p["exclude"] or None)

    def footer(f):
        with ctx.storage.open(f["uri"], "rb", block_size=256 * 1024) as fh:  # the footer only, not 5 MB of data
            md = pq.ParquetFile(fh).metadata
        groups = [md.row_group(g) for g in range(md.num_row_groups)]
        return {**f, "rows": md.num_rows,
                "rg_rows": [g.num_rows for g in groups],
                "rg_bytes": [sum(g.column(c).total_compressed_size for c in range(g.num_columns)) for g in groups]}

    with ThreadPoolExecutor(max(1, int(p["threads"]))) as pool:
        out = list(pool.map(footer, files))
    ctx.log.info("read the footers of %d Parquet files under %s", len(out), _root(p))
    return out


def _key(rel: str) -> str:
    return os.path.splitext(rel)[0]


class ParquetPlan(SourceOperator):
    name = "parquet_plan"
    version = "1.2.0"
    category = "source"
    description = ("List Parquet files with a split plan from their footers: one item per file, for split_parquet to cut into "
                   "pieces numbered as one table (part-000000.parquet, ...).")
    # written out in each class: the platform reads params without running the code (no **shared dicts)
    params = {
        "backend": param("cold", description="Storage backend name"),
        "prefix": param("", description="Folder inside the backend (its sub-folders too)"),
        "include": param(["**/*.parquet"], description="Glob patterns to include (** = any depth)"),
        "exclude": param([], description="Glob patterns to exclude"),
        "target_mb": param(256, description="About how large each piece is, in MB (compressed, like the files)"),
        "threads": param(32, description="Footers read at once"),
        "rows_per_piece": param(0, description="Fixed rows per piece instead of a size (0: from target_mb, per file)"),
    }

    def list(self, partition, ctx):
        facts = _footers(self.p, ctx)
        target = max(0.01, float(self.p["target_mb"])) * MB
        fixed = max(0, int(self.p["rows_per_piece"] or 0))
        plans, total = [], 0
        for f in facts:
            size = sum(f["rg_bytes"])
            per = fixed or (max(1, int(f["rows"] * target / size)) if size else max(1, f["rows"]))
            parts = -(-f["rows"] // per) if f["rows"] else 0
            plans.append((f, per, total, parts))
            total += parts
        digits = max(6, len(str(max(total - 1, 0))))
        ctx.log.info("plan: %d files -> %d pieces (part-%s ... part-%s)", len(facts), total, "0" * digits, str(max(total - 1, 0)).zfill(digits))
        for f, per, first, parts in plans:
            plan = {"per": per, "first": first, "parts": parts, "digits": digits}
            # the plan is part of the fingerprint: a file that moved in the numbering (another file added before it)
            # is split again under its new numbers instead of reusing pieces with the old ones
            yield NewItem(key=_key(f["rel"]), uri=f["uri"], fingerprint=_id(f["fingerprint"], per, first, parts, digits),
                          meta={"size": f["size"], "ext": ".parquet", "name": os.path.basename(f["rel"]), "rows": f["rows"],
                                "row_groups": len(f["rg_rows"]), "plan": plan},
                          fields={"rows": f["rows"], "pieces": parts, "first_piece": first})


class ParquetSlices(SourceOperator):
    name = "parquet_slices"
    version = "1.2.0"
    category = "source"
    description = ("Virtual split of Parquet files: one item per run of whole row groups of about target_mb, numbered as one table "
                   "(part-000000, ...). Nothing is copied: table operators read only the item's row groups.")
    params = {
        "backend": param("cold", description="Storage backend name"),
        "prefix": param("", description="Folder inside the backend (its sub-folders too)"),
        "include": param(["**/*.parquet"], description="Glob patterns to include (** = any depth)"),
        "exclude": param([], description="Glob patterns to exclude"),
        "target_mb": param(256, description="About how large each piece is, in MB (compressed, like the files)"),
        "threads": param(32, description="Footers read at once"),
    }

    def list(self, partition, ctx):
        facts = _footers(self.p, ctx)
        target = max(0.01, float(self.p["target_mb"])) * MB
        slices = []  # (file, first row group, end row group, rows, bytes)
        for f in facts:
            a = 0
            while a < len(f["rg_rows"]):
                b, nbytes, rows = a, 0, 0
                while b < len(f["rg_rows"]) and (b == a or nbytes + f["rg_bytes"][b] <= target):
                    nbytes += f["rg_bytes"][b]
                    rows += f["rg_rows"][b]
                    b += 1
                slices.append((f, a, b, rows, nbytes))
                a = b
            big = [n for n in f["rg_bytes"] if n > 2 * target]
            if big:
                ctx.log.warning("%s: %d row groups larger than twice target_mb (up to %.0f MB): a slice is at least one row group",
                                f["rel"], len(big), max(big) / MB)
        digits = max(6, len(str(max(len(slices) - 1, 0))))
        ctx.log.info("slices: %d files -> %d slices", len(facts), len(slices))
        for n, (f, a, b, rows, nbytes) in enumerate(slices):
            yield NewItem(key=f"part-{n:0{digits}d}", uri=f["uri"], fingerprint=_id(f["fingerprint"], a, b),
                          meta={"slice": {"uri": f["uri"], "row_groups": [a, b]}, "ext": ".parquet", "size": nbytes, "rows": rows,
                                "source_key": _key(f["rel"]), "name": os.path.basename(f["rel"])},
                          fields={"rows": rows, "row_groups": b - a, "file": _key(f["rel"])[-64:]})
