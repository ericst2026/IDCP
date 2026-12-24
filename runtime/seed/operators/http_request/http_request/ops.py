"""http_request: call an HTTP API for every item (a REST service, a model server, a lookup), with the item's values
in the URL, the query and the body; retries, a rate limit and several requests at once; the answer added to the item."""

from __future__ import annotations

import json
import os
import re
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from flowsdk import Operator, param

PLACE = re.compile(r"\{(secret:\w+|idcp_api|[\w.-]+)\}")
WHOLE = re.compile(r"^\{([\w.-]+)\}$")


def get_path(obj, path, default=None):
    """A value by its dotted path: "a.b.0.c" (list positions as numbers)."""
    cur = obj
    for part in str(path).split("."):
        if isinstance(cur, dict):
            if part not in cur:
                return default
            cur = cur[part]
        elif isinstance(cur, list) and part.lstrip("-").isdigit() and -len(cur) <= int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return default
    return cur


class HttpRequest(Operator):
    name = "http_request"
    version = "2.0.1"
    category = "web"
    description = "Call an HTTP API for every item: the item's values in the URL, query and body; retries, a rate limit, requests at once; the answer added to the item."
    input_kind = "json"
    output_ext = ".json"
    deterministic = False
    params = {
        "url": param("", description="The address; {field} inserts an item value (URL-encoded; a.b for a nested one), {idcp_api} the IDCP API as the workers reach it"),
        "method": param("GET", description="HTTP method", enum=["GET", "POST", "PUT", "PATCH", "DELETE"]),
        "query": param({}, description="Query parameters, {name: value}; values may hold {field}"),
        "headers": param({}, description="Extra headers, {name: value}; {secret:NAME} inserts a platform secret, {field} an item value"),
        "body": param("item", description="What POST/PUT/PATCH send: the whole item, one field of it, a template, or nothing", enum=["item", "field", "template", "none"]),
        "body_field": param("", description="The field sent when body = field"),
        "body_template": param({}, description='The JSON sent when body = template; "{field}" alone puts the value as it is (a number stays a number), inside a text it is inserted as text'),
        "response_field": param("", description="Keep only this part of a JSON answer (dotted path, e.g. data.score or choices.0.message.content; empty: all of it)"),
        "output": param("merge", description="merge: the item with the answer added in out_field; response: only {status, url, response}", enum=["merge", "response"]),
        "out_field": param("response", description="The field the answer goes into (output = merge)"),
        "fail_on_status": param(True, description="Fail the item on HTTP 4xx/5xx (after the retries); off: the item keeps status and error"),
        "retries": param(3, description="Tries more on no answer, HTTP 429 and 5xx (waiting backoff_s, doubled each time; Retry-After is followed)"),
        "backoff_s": param(1.0, description="Seconds before the first retry"),
        "rate_per_s": param(0.0, description="At most this many requests per second from each worker (0: no limit)"),
        "concurrency": param(4, description="Requests at once in each worker (the items of a batch go in parallel)"),
        "timeout_s": param(30, description="Seconds before one request gives up"),
        "verify_tls": param(True, description="Check the server's HTTPS certificate (off only for a company server with its own certificate)"),
    }

    def setup(self, ctx):
        self._lock = threading.Lock()
        self._next = 0.0
        self._done = {}  # answers of a batch that failed, until the platform asks for each item again
        self._tls = None if self.p["verify_tls"] else ssl._create_unverified_context()  # noqa: S323 - the flow's choice

    # ------------------------------------------------------------ values of the item in the request

    def _value(self, name, row, ctx):
        if name == "idcp_api":
            return (os.environ.get("IDFP_API_URL") or "").rstrip("/")
        if name.startswith("secret:"):
            return ctx.secret(name[7:])
        v = get_path(row, name, "")
        return v if isinstance(v, str) else json.dumps(v) if isinstance(v, (dict, list)) else str(v)

    def _text(self, template, row, ctx, encode=False, mask=False):
        """The template with the item's values; with mask, a secret shows as *** (for logs, errors and the output)."""
        from urllib.parse import quote

        def put(m):
            if mask and m.group(1).startswith("secret:"):
                return "***"
            v = self._value(m.group(1), row, ctx)
            return quote(v, safe="") if encode and m.group(1) not in ("idcp_api",) else v

        return PLACE.sub(put, str(template))

    def _fill(self, tpl, row, ctx):
        """A body template: "{field}" alone gives the value itself, in a longer text it is inserted as text."""
        if isinstance(tpl, dict):
            return {k: self._fill(v, row, ctx) for k, v in tpl.items()}
        if isinstance(tpl, list):
            return [self._fill(v, row, ctx) for v in tpl]
        if isinstance(tpl, str):
            m = WHOLE.match(tpl)
            if m and m.group(1) != "idcp_api" and not m.group(1).startswith("secret:"):
                return get_path(row, m.group(1))
            return self._text(tpl, row, ctx)
        return tpl

    # ------------------------------------------------------------ one request

    def _wait_turn(self):
        rate = float(self.p["rate_per_s"] or 0)
        if rate <= 0:
            return
        with self._lock:
            now = time.monotonic()
            at = max(now, self._next)
            self._next = at + 1.0 / rate
        if at > now:
            time.sleep(at - now)

    def _call(self, value, ctx):
        import urllib.error
        import urllib.request
        from urllib.parse import urlencode

        if not self.p["url"]:
            raise ValueError("http_request: set `url`")
        row = value if isinstance(value, dict) else {"value": value}
        url = self._text(self.p["url"], row, ctx, encode=True)
        shown = self._text(self.p["url"], row, ctx, encode=True, mask=True)  # what logs, errors and the output show
        query = {k: self._text(v, row, ctx) for k, v in (self.p["query"] or {}).items()}
        if query:
            url += ("&" if "?" in url else "?") + urlencode(query)
            shown_query = {k: self._text(v, row, ctx, mask=True) for k, v in (self.p["query"] or {}).items()}
            shown += ("&" if "?" in shown else "?") + urlencode(shown_query, safe="*")
        headers = {k: self._text(v, row, ctx) for k, v in (self.p["headers"] or {}).items()}
        data = None
        if self.p["method"] not in ("GET", "DELETE") and self.p["body"] != "none":
            payload = {"item": lambda: row, "field": lambda: get_path(row, self.p["body_field"]),
                       "template": lambda: self._fill(self.p["body_template"] or {}, row, ctx)}[self.p["body"]]()
            data = payload.encode() if isinstance(payload, str) else json.dumps(payload, default=str).encode()
            headers.setdefault("Content-Type", "application/json" if not isinstance(payload, str) else "text/plain; charset=utf-8")
        tries, wait = int(self.p["retries"]) + 1, float(self.p["backoff_s"])
        for attempt in range(tries):
            self._wait_turn()
            req = urllib.request.Request(url, data=data, method=self.p["method"], headers=headers)
            retry_after = None
            try:
                with urllib.request.urlopen(req, timeout=self.p["timeout_s"], context=self._tls) as resp:  # noqa: S310 - the flow's URL
                    status, body, ctype = resp.status, resp.read(), resp.headers.get("Content-Type", "")
                    error = None
            except urllib.error.HTTPError as exc:
                status, body, ctype = exc.code, exc.read(), exc.headers.get("Content-Type", "")
                error = f"HTTP {status}"
                retry_after = exc.headers.get("Retry-After")
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                status, body, ctype, error = 0, b"", "", f"no answer: {getattr(exc, 'reason', exc)}"
            if (status == 0 or status == 429 or status >= 500) and attempt < tries - 1:
                pause = float(retry_after) if retry_after and str(retry_after).isdigit() else wait
                print(f"http_request: {shown}: {error}; again in {pause:g} s ({attempt + 1}/{tries - 1})", flush=True)
                time.sleep(min(pause, 300))
                wait *= 2
                continue
            break
        if (status == 0 or status >= 400) and self.p["fail_on_status"]:
            raise RuntimeError(f"{error} from {shown}: {body[:300]!r}")
        try:
            parsed = json.loads(body) if "json" in ctype or body[:1] in (b"{", b"[") else body.decode("utf-8", "replace")
        except ValueError:
            parsed = body.decode("utf-8", "replace")
        if self.p["response_field"] and isinstance(parsed, (dict, list)):
            parsed = get_path(parsed, self.p["response_field"])
        if self.p["output"] == "response":
            out = {"status": status, "url": shown, "response": parsed}
        else:
            out = {**row, self.p["out_field"] or "response": parsed, "status": status}
        if error and status >= 400 or status == 0:
            out["error"] = error
        return out

    # ------------------------------------------------------------ the items of a batch, several at once

    @staticmethod
    def _key(value):
        return json.dumps(value, sort_keys=True, default=str)

    def _try(self, value, ctx):
        try:
            return self._call(value, ctx)
        except Exception as exc:  # noqa: BLE001 - handed back per item
            return exc

    def process_batch(self, values, ctx):
        # an item of a failed batch that is asked for again alone: its answer from that batch (not sent twice)
        if len(values) == 1 and self._key(values[0]) in self._done:
            return [self._done.pop(self._key(values[0]))]
        n = max(1, int(self.p["concurrency"] or 1))
        if n == 1 or len(values) == 1:
            results = [self._try(v, ctx) for v in values]
        else:
            with ThreadPoolExecutor(max_workers=min(n, len(values))) as pool:
                results = list(pool.map(lambda v: self._try(v, ctx), values))
        bad = [r for r in results if isinstance(r, BaseException)]
        if bad and len(values) > 1:
            # the platform then asks for each item alone: keep the answers that came, so their requests are not sent again
            if len(self._done) > 10000:
                self._done.clear()
            for v, r in zip(values, results):
                if not isinstance(r, BaseException):
                    self._done[self._key(v)] = r
        if bad:
            raise bad[0]
        return results
