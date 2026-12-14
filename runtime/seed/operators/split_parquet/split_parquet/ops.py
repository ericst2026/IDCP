"""split_parquet: Split large Parquet files into smaller Parquet files (about N MB each), so later steps share the work.

One 8 GB file is one item, and one item runs on one CPU. Split into ~256 MB pieces it becomes ~32 items that every
worker can take. The data is copied with pyarrow, a record batch at a time (no Python rows), so it is fast and the
schema stays exactly as it was. A file already near the target size is passed on as it is (no copy).
"""

from __future__ import annotations

import os
import tempfile

from flowsdk import NewItem, Operator, param

MB = 1024 * 1024


class SplitParquet(Operator):
    name = "split_parquet"
    version = "1.0.0"
    category = "records"
    description = "Split large Parquet files into smaller Parquet files (about N MB each), so later steps share the work across the cluster."
    shape = "split"
    input_kind = "file"
    output_ext = ".parquet"
    params = {
        "target_mb": param(256, description="About how large each piece is, in MB (compressed, like the source file)"),
        "rows_per_piece": param(0, description="Fixed rows per piece instead of a size (0: work it out from target_mb)"),
        "compression": param("zstd", description="Compression of the pieces", enum=["zstd", "snappy", "gzip", "none"]),
        "keep_small": param(True, description="Pass a file that is already about the target size on as it is, without copying it"),
    }

    def process(self, item, ctx):
        import pyarrow.parquet as pq
        from idfp.storage import join

        with ctx.storage.open(item.uri, "rb") as fh:
            pf = pq.ParquetFile(fh)
            md = pf.metadata
            total = md.num_rows
            size = sum(md.row_group(g).column(c).total_compressed_size for g in range(md.num_row_groups) for c in range(md.num_columns))
            target = max(1.0, float(self.p["target_mb"])) * MB
            fixed = max(0, int(self.p["rows_per_piece"] or 0))
            per = fixed or (max(1, int(total * target / size)) if size else max(1, total))
            if total <= per and (self.p["keep_small"] or total == 0):
                yield NewItem(key=item.key, uri=item.uri, meta={"rows": total, "ext": ".parquet", "parent_key": item.key, "part": 0, "copied": False})
                return
            comp = None if self.p["compression"] == "none" else self.p["compression"]
            schema = pf.schema_arrow
            state = {"w": None, "path": None, "rows": 0, "part": 0}

            def start():
                fd, state["path"] = tempfile.mkstemp(suffix=".parquet", prefix="idfp-split-")
                os.close(fd)
                state["w"], state["rows"] = pq.ParquetWriter(state["path"], schema, compression=comp), 0

            def finish():
                state["w"].close()
                state["w"] = None
                key = f"{item.key}/{state['part']:05d}"
                uri = join(ctx.run_root, ctx.step_id, f"{key}.parquet")
                try:
                    sha = ctx.storage.write_file_atomic(uri, state["path"])
                finally:
                    os.remove(state["path"])
                done = NewItem(key=key, uri=uri, fingerprint=sha,
                               meta={"rows": state["rows"], "ext": ".parquet", "parent_key": item.key, "part": state["part"], "copied": True})
                state["part"] += 1
                return done

            try:
                for batch in pf.iter_batches(batch_size=min(per, 65_536)):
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
