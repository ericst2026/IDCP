"""split_parquet: Split large Parquet files into smaller Parquet files (about N MB each), so later steps share the work.

One 8 GB file is one item, and one item runs on one CPU. Split into ~256 MB pieces it becomes ~32 items that every
worker can take. The data is copied with pyarrow, a record batch at a time (no Python rows), so it is fast and the
schema stays exactly as it was.

Two ways to name the pieces:
  - after the source file (input from list_files): <file key>/00000.parquet, <file key>/00001.parquet, ...
    The size is measured on the first piece and the rest are sized from it. A file already near the target size is
    passed on as it is (no copy).
  - numbered as one table (input from parquet_plan): part-000000.parquet, part-000001.parquet, ... across all files.
    parquet_plan read every file's footer first and gave each file its rows per piece and its first number, so every
    file is split in parallel, each piece is written once under its final name, and a retry writes the same names.
"""

from __future__ import annotations

import os
import tempfile

from flowsdk import NewItem, Operator, param

MB = 1024 * 1024
# Parquet's codec names -> pyarrow's (compression "same": the pieces keep the source's codec, so sizes match it)
CODECS = {"UNCOMPRESSED": None, "SNAPPY": "snappy", "GZIP": "gzip", "ZSTD": "zstd", "LZ4": "lz4", "LZ4_RAW": "lz4", "BROTLI": "brotli"}


def source_codec(md) -> str | None:
    """The codec of a Parquet file (of its first column chunk), as pyarrow names it."""
    if not md.num_row_groups or not md.num_columns:
        return "zstd"
    return CODECS.get(str(md.row_group(0).column(0).compression).upper(), "zstd")


class SplitParquet(Operator):
    name = "split_parquet"
    version = "1.2.0"
    category = "records"
    description = ("Split large Parquet files into smaller Parquet files (about N MB each), so later steps share the work across the "
                   "cluster. After parquet_plan the pieces are numbered as one table (part-000000.parquet, ...).")
    shape = "split"
    input_kind = "file"
    output_ext = ".parquet"
    params = {
        "target_mb": param(256, description="About how large each piece is, in MB (compressed, like the source file). "
                                            "After parquet_plan its own target_mb is used"),
        "rows_per_piece": param(0, description="Fixed rows per piece instead of a size (0: work it out from target_mb)"),
        "compression": param("same", description="Compression of the pieces (same: the source file's, so sizes match it)",
                             enum=["same", "zstd", "snappy", "gzip", "none"]),
        "keep_small": param(True, description="Pass a file that is already about the target size on as it is, without copying it "
                                              "(not after parquet_plan: every piece gets its number)"),
    }

    def process(self, item, ctx):
        import pyarrow.parquet as pq
        from idfp.records import row_groups_of
        from idfp.storage import join

        plan = (item.meta or {}).get("plan")
        groups = row_groups_of(item)  # a virtual slice (parquet_slices): only its row groups
        with ctx.storage.open(item.uri, "rb") as fh:
            pf = pq.ParquetFile(fh)
            md = pf.metadata
            rgs = groups if groups is not None else list(range(md.num_row_groups))
            total = sum(md.row_group(g).num_rows for g in rgs)
            size = sum(md.row_group(g).column(c).total_compressed_size for g in rgs for c in range(md.num_columns))
            if self.p["compression"] == "same":
                comp = source_codec(md)
            else:
                comp = None if self.p["compression"] == "none" else self.p["compression"]
            if plan:  # numbered: rows per piece and first number come from parquet_plan
                per, first, digits = max(1, int(plan["per"])), int(plan["first"]), int(plan["digits"])
                fixed = True
            else:
                target = max(0.01, float(self.p["target_mb"])) * MB
                fixed = max(0, int(self.p["rows_per_piece"] or 0))
                per = fixed or (max(1, int(total * target / size)) if size else max(1, total))
                if total <= per and groups is None and (self.p["keep_small"] or total == 0):
                    yield NewItem(key=item.key, uri=item.uri, meta={"rows": total, "ext": ".parquet", "parent_key": item.key, "part": 0, "copied": False})
                    return
            if plan and total and total <= per and groups is None:
                # one piece: the whole file under its number (a link or a server-side copy where storage allows)
                key = f"part-{first:0{digits}d}"
                uri = join(ctx.step_dir, f"{key}.parquet")
                sha = ctx.storage.copy(item.uri, uri)
                yield NewItem(key=key, uri=uri, fingerprint=sha,
                              meta={"rows": total, "ext": ".parquet", "parent_key": item.key, "part": 0, "number": first, "copied": True})
                return
            schema = pf.schema_arrow
            state = {"w": None, "path": None, "rows": 0, "part": 0}

            def start():
                fd, state["path"] = tempfile.mkstemp(suffix=".parquet", prefix="idfp-split-")
                os.close(fd)
                state["w"], state["rows"] = pq.ParquetWriter(state["path"], schema, compression=comp), 0

            def finish():
                nonlocal per
                state["w"].close()
                state["w"] = None
                if not fixed and state["part"] == 0 and state["rows"] >= per:
                    # the pieces may compress differently from the source (another codec, other row groups):
                    # measure the first full piece and size the rest from it, so they come out near target_mb
                    written = os.path.getsize(state["path"])
                    if written:
                        per = max(1, int(per * target / written))
                if plan:
                    number = first + state["part"]
                    key = f"part-{number:0{digits}d}"
                else:
                    number = None
                    key = f"{item.key}/{state['part']:05d}"
                uri = join(ctx.step_dir, f"{key}.parquet")
                try:
                    sha = ctx.storage.write_file_atomic(uri, state["path"])
                finally:
                    os.remove(state["path"])
                meta = {"rows": state["rows"], "ext": ".parquet", "parent_key": item.key, "part": state["part"], "copied": True}
                if number is not None:
                    meta["number"] = number
                done = NewItem(key=key, uri=uri, fingerprint=sha, meta=meta)
                state["part"] += 1
                return done

            try:
                for batch in pf.iter_batches(batch_size=min(per, 65_536), row_groups=rgs):
                    at = 0
                    while at < batch.num_rows:
                        if state["w"] is None:
                            start()
                        take = min(per - state["rows"], batch.num_rows - at)
                        state["w"].write_batch(batch.slice(at, take))
                        state["rows"] += take
                        at += take
                        if state["rows"] >= per:
                            yield finish()
                if state["w"] is not None:
                    yield finish()
            finally:
                if state["w"] is not None:
                    state["w"].close()
                if state["path"] and os.path.exists(state["path"]):
                    os.remove(state["path"])
            if plan and state["part"] != int(plan["parts"]):
                raise RuntimeError(f"{item.key}: made {state['part']} pieces, the plan has {plan['parts']} "
                                   "(the file changed after parquet_plan read it: run again)")
