"""Regression tests: what source items hand to the cache and to conditions. Web folder files get a fingerprint
that changes with their content (not a constant "0-"), and asset_items keeps the producer's fields."""

from __future__ import annotations

import functools
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from conftest import std_op
from idfp import connectors
from idfp.runtime.host import list_partition, list_partitions


def test_web_folder_fingerprint_follows_the_file(tmp_path):
    (tmp_path / "docs" / "sub").mkdir(parents=True)
    f = tmp_path / "docs" / "sub" / "a.txt"
    f.write_text("first version")
    handler = functools.partial(SimpleHTTPRequestHandler, directory=str(tmp_path))
    handler.log_message = lambda *a, **k: None
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        cfg = {"name": "web", "connector": "http_files", "settings": {"base_url": f"http://127.0.0.1:{srv.server_address[1]}"}}
        c = connectors.build(cfg)
        [one] = c.list_files("docs")
        assert one["rel"] == "sub/a.txt" and one["size"] == len("first version"), one
        assert one["fingerprint"] != "0-" and not one["fingerprint"].startswith("0-"), one
        c.close()
        assert connectors.build(cfg).list_files("docs")[0]["fingerprint"] == one["fingerprint"]  # unchanged: same

        time.sleep(1.1)  # Last-Modified has whole seconds
        f.write_text("the second, longer version")
        c = connectors.build(cfg)
        [two] = c.list_files("docs")
        assert two["size"] == len("the second, longer version") and two["fingerprint"] != one["fingerprint"], two
        assert all(e["detail"] != "0 B" for e in c.browse("docs/sub"))  # unknown sizes are not shown as 0 B
        c.close()
    finally:
        srv.shutdown()


def test_asset_items_keeps_the_producers_fields(tmp_path):
    (tmp_path / "warm").mkdir()
    backends = {"warm": {"name": "warm", "kind": "posix", "posix": {"path": str(tmp_path / "warm")}}}
    class Api:
        reader: dict = {}

        def asset_items(self, name, version, skip, limit):
            return {"total": 1, "items": [{"key": "all", "output_uri": "idfp://warm/runs/r0/x/all.json", "output_sha": "abc",
                                           "meta": {"size": 3}, "fields": {"rows": 4314, "dropped": 3}}]}

    spec = {"run_id": "r1", "step_id": "train", "run_root": "idfp://warm/runs/r1", "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": std_op("asset_items"), "params": {"asset": "x"}, "signature": "s"}}
    api = Api()
    [item] = [i for p in list_partitions(spec, api) for i in list_partition(spec, p, api)]
    assert item["fields"] == {"rows": 4314, "dropped": 3} and item["meta"] == {"size": 3} and item["fingerprint"] == "abc"
