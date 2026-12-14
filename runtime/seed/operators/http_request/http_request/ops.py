"""http_request: Call an HTTP API once per item (URL and body from the item's JSON fields)."""

from __future__ import annotations
import json
import re
from flowsdk import Operator, param


class HttpRequest(Operator):
    name = "http_request"
    version = "1.0.0"
    category = "web"
    description = "Call an HTTP API once per item (URL and body from the item's JSON fields)."
    input_kind = "json"
    output_ext = ".json"
    deterministic = False
    params = {
        "url": param("", description="URL; {field} inserts a value from the item, e.g. https://api/x/{id}"),
        "method": param("GET", description="HTTP method", enum=["GET", "POST", "PUT", "PATCH", "DELETE"]),
        "headers": param({}, description="Extra headers; {secret:NAME} inserts a platform secret"),
        "body": param("item", description="Body for POST/PUT/PATCH: the whole item, one field of it, or none", enum=["item", "field", "none"]),
        "body_field": param("", description="Field used as the body when body = field"),
        "timeout_s": param(30, description="Seconds before giving up"),
        "fail_on_status": param(True, description="Fail the item on HTTP 4xx/5xx"),
    }

    def process(self, value, ctx):
        import urllib.error
        import urllib.request
        from urllib.parse import quote

        if not self.p["url"]:
            raise ValueError("http_request: set `url`")
        row = value if isinstance(value, dict) else {"value": value}
        url = re.sub(r"\{([\w.]+)\}", lambda m: quote(str(row.get(m.group(1), "")), safe=""), self.p["url"])
        headers = {k: re.sub(r"\{secret:(\w+)\}", lambda m: ctx.secret(m.group(1)), str(v)) for k, v in (self.p["headers"] or {}).items()}
        data = None
        if self.p["method"] not in ("GET", "DELETE") and self.p["body"] != "none":
            payload = row if self.p["body"] == "item" else row.get(self.p["body_field"])
            data = payload.encode() if isinstance(payload, str) else json.dumps(payload, default=str).encode()
            headers.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(url, data=data, method=self.p["method"], headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.p["timeout_s"]) as resp:  # noqa: S310 - the URL is the flow's choice
                status, body, ctype = resp.status, resp.read(), resp.headers.get("Content-Type", "")
        except urllib.error.HTTPError as exc:
            status, body, ctype = exc.code, exc.read(), exc.headers.get("Content-Type", "")
        if status >= 400 and self.p["fail_on_status"]:
            raise RuntimeError(f"HTTP {status} from {url}: {body[:300]!r}")
        try:
            parsed = json.loads(body) if "json" in ctype or body[:1] in (b"{", b"[") else body.decode("utf-8", "replace")
        except ValueError:
            parsed = body.decode("utf-8", "replace")
        return {"status": status, "url": url, "response": parsed}
