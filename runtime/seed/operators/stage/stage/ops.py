"""stage: Copy files from cold storage into the run's warm work area (same relative path)."""

from __future__ import annotations
from flowsdk import Operator
from idfp.storage import uri_ext


class Stage(Operator):
    """Copies an input file into the run's work area (cold -> warm), keeping its key and extension."""

    name = "stage"
    version = "1.0.0"
    category = "storage"
    description = "Copy files from cold storage into the run's warm work area (same relative path)."
    input_kind = "file"
    output_ext = "same"

    def process(self, item, ctx):
        # streamed: a file of any size is copied in chunks, never held in memory
        from idfp.runtime.host import Written

        uri = ctx.output_uri(item.key, (item.meta or {}).get("ext") or uri_ext(item.uri) or ".bin")
        return Written(uri=uri, sha=ctx.storage.copy(item.uri, uri))
