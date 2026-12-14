"""The driver's and workers' view of the control plane: a thin HTTP client for the internal API.

LocalApi (in idfp.services) offers the same methods by calling the server code directly; tests and the
in-process launcher use it.
"""

from __future__ import annotations

import logging
import os
import time

import httpx

log = logging.getLogger("idfp.api")

# How long a call keeps trying while the control plane cannot be reached (network or DNS hiccup, API restart, a busy
# host): long enough to ride such an outage out instead of failing a run whose work is done.
RETRY_SECONDS = float(os.environ.get("IDFP_API_RETRY_SECONDS", "300"))
# Errors the API itself answered (500) are retried only briefly: they are usually not transient.
SERVER_ERROR_RETRY_SECONDS = 15.0
# Finishing runs the quality checks on the run's data, which can take minutes on large runs.
FINISH_TIMEOUT = float(os.environ.get("IDFP_FINISH_TIMEOUT", "900"))
TRANSIENT_STATUS = {502, 503, 504}


class ControlPlaneUnreachable(RuntimeError):
    """The internal API could not be reached for RETRY_SECONDS: not the run's fault (a new driver can go on)."""


class ApiClient:
    def __init__(self, url: str, token: str, timeout: float = 60.0, retry_seconds: float | None = None):
        self.url = url.rstrip("/")
        self.http = httpx.Client(base_url=self.url, headers={"X-IDFP-Token": token}, timeout=timeout)
        self.retry_seconds = RETRY_SECONDS if retry_seconds is None else retry_seconds
        self.reader: dict = {}  # {"run", "step"} of the step using this client: asset reads are recorded with it

    def _call(self, method: str, path: str, **kw):
        start = time.monotonic()
        attempt = 0
        while True:
            try:
                r = self.http.request(method, path, **kw)
                if r.status_code >= 500:
                    raise httpx.HTTPStatusError(f"{r.status_code} {r.text[:200]}", request=r.request, response=r)
                r.raise_for_status()
                if attempt:
                    log.warning("control plane reachable again (%s %s)", method, path)
                return r.json() if r.headers.get("content-type", "").startswith("application/json") else r.content
            except (httpx.TransportError, httpx.HTTPStatusError) as exc:
                code = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None else None
                if code is not None and code < 500:
                    raise
                budget = self.retry_seconds if code is None or code in TRANSIENT_STATUS else min(self.retry_seconds, SERVER_ERROR_RETRY_SECONDS)
                waited = time.monotonic() - start
                if waited >= budget:
                    if code is None or code in TRANSIENT_STATUS:
                        raise ControlPlaneUnreachable(f"control plane unreachable for {waited:.0f} s: {exc}") from exc
                    raise RuntimeError(f"control plane error: {exc}") from exc
                if not attempt:
                    log.warning("control plane not answering (%s %s: %s); retrying for up to %.0f s", method, path, exc, budget)
                time.sleep(min(10.0, 0.5 * 2**attempt, max(0.1, budget - waited)))
                attempt += 1

    def context(self, run_id: str) -> dict:
        # the one-time key the launcher gave this driver (the context holds data source secrets)
        return self._call("GET", f"/internal/runs/{run_id}/context", headers={"X-IDFP-Run-Key": os.environ.get("IDFP_RUN_CONTEXT_KEY", "")})

    def heartbeat(self, run_id: str, worker: str) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/heartbeat", json={"worker": worker})

    def claim(self, run_id: str, step_id: str, n: int, worker: str) -> list[dict]:
        return self._call("POST", f"/internal/runs/{run_id}/steps/{step_id}/claim", json={"n": n, "worker": worker})

    def report(self, run_id: str, step_id: str, worker: str, results: list[dict]) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/steps/{step_id}/report", json={"worker": worker, "results": results})

    def add_source_items(self, run_id: str, step_id: str, items: list[dict]) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/steps/{step_id}/source-items", json={"items": items})

    def mark_listed(self, run_id: str, step_id: str) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/steps/{step_id}/listed")

    def release(self, run_id: str, worker: str) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/release", json={"worker": worker})

    def set_status(self, run_id: str, status: str, error: str | None = None) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/status", json={"status": status, "error": error})

    def finish(self, run_id: str, worker: str | None = None) -> dict:
        # the API runs the quality checks before answering; a repeated call returns the first one's outcome
        return self._call("POST", f"/internal/runs/{run_id}/finish", json={"worker": worker}, timeout=FINISH_TIMEOUT)

    def log(self, run_id: str, entries: list[dict]) -> dict:
        return self._call("POST", f"/internal/runs/{run_id}/logs", json={"entries": entries})

    def members(self, run_id: str, step_id: str, group: str, after: str | None = None, limit: int = 500) -> list[dict]:
        """One page of an aggregate group's members (key order, after `after`)."""
        return self._call("GET", f"/internal/runs/{run_id}/steps/{step_id}/members",
                          params={"group": group, "limit": limit, **({"after": after} if after is not None else {})})

    def lookup_items(self, run_id: str, step_id: str, after: str | None = None, limit: int = 500) -> list[dict]:
        """One page of the lookup side of a step (lookup match all; key order, after `after`)."""
        return self._call("GET", f"/internal/runs/{run_id}/steps/{step_id}/lookup",
                          params={"limit": limit, **({"after": after} if after is not None else {})})

    def package_bytes(self, sha: str) -> bytes:
        return self._call("GET", f"/internal/packages/{sha}")

    def asset_items(self, name: str, version: int | str, skip: int = 0, limit: int = 1000) -> dict:
        return self._call("GET", f"/internal/assets/{name}/versions/{version}/items", params={"skip": skip, "limit": limit, **self.reader})
