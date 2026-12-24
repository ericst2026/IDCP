"""http_request: secrets never shown in logs, errors or the output; a failed batch does not send the other requests again."""

from __future__ import annotations

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "seed", "operators", "http_request"))
from http_request.ops import HttpRequest  # noqa: E402

SEEN = []


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        SEEN.append(self.path)
        code = 404 if "bad" in self.path else 200
        body = json.dumps({"path": self.path.split("?")[0]}).encode()  # not the query: it holds the secret
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class Ctx:
    def secret(self, name):
        return "s3cr3t-value"


@pytest.fixture
def server():
    SEEN.clear()
    srv = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}"
    srv.shutdown()


def make(**params):
    op = HttpRequest(**params)
    op.setup(Ctx())
    return op


def test_secret_masked_in_output_and_errors(server, capsys):
    op = make(url=server + "/x/{id}?key={secret:API_KEY}", query={"token": "{secret:API_KEY}"}, output="response", retries=0)
    out = op.process_batch([{"id": "a"}], Ctx())[0]
    assert "s3cr3t-value" in SEEN[0]  # the server gets the secret
    assert "s3cr3t-value" not in json.dumps(out) and "***" in out["url"]
    with pytest.raises(RuntimeError) as err:
        op.process_batch([{"id": "bad"}], Ctx())
    assert "s3cr3t-value" not in str(err.value) and "***" in str(err.value)
    assert "s3cr3t-value" not in capsys.readouterr().out


def test_failed_batch_does_not_send_again(server):
    op = make(url=server + "/item/{id}", retries=0, concurrency=2)
    items = [{"id": "a"}, {"id": "bad"}, {"id": "c"}]
    with pytest.raises(RuntimeError):
        op.process_batch(items, Ctx())
    assert len(SEEN) == 3
    # the platform asks again item by item: the two that worked come from the batch's answers
    assert op.process_batch([items[0]], Ctx())[0]["response"]["path"] == "/item/a"
    with pytest.raises(RuntimeError):
        op.process_batch([items[1]], Ctx())
    assert op.process_batch([items[2]], Ctx())[0]["response"]["path"] == "/item/c"
    assert sorted(SEEN) == ["/item/a", "/item/bad", "/item/bad", "/item/c"]
