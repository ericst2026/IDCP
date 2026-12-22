"""The run driver: one per run, inside the Ray cluster (submitted as a Ray job).

  server decides WHAT (ledger)  ->  driver decides WHO (claims, batches, sends)  ->  Ray decides WHERE
  ->  workers DO IT (generic host)

Loop: heartbeat (pause/cancel/open steps) -> for each open step, claim pending items in batches and hand
them to free workers (bounded in flight = backpressure) -> collect results -> report -> repeat until no
step is open. The driver holds no state that matters: if it dies, the server starts a new one and the
ledger says exactly what is left.

Backends: "ray" (tasks / actor pools / listing tasks on the cluster) and "local" (a thread pool in this
process — development, tests, and steps with strategy `local`).
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import socket
import time
import uuid
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from typing import Any

from ..graph import topo_order
from . import host, requirements
from .api_client import ControlPlaneUnreachable

log = logging.getLogger("idfp.driver")

# A ray_actors replica that has not started after this long (while nothing else of the run holds the cluster)
# is given up: Ray would keep its batches queued forever. Installing `requirements` can take longer.
ACTOR_START_SECONDS = float(os.environ.get("IDFP_ACTOR_START_SECONDS", "120"))
REQUIREMENTS_START_SECONDS = 600.0  # Ray's own runtime_env setup limit


def ray_options(step: dict, for_actor: bool) -> dict:
    """Step settings -> Ray options. The ONLY place where flow settings become Ray settings
    (v1: fixed cluster and shared pool; a future pool/label goes here)."""
    res = {**(step.get("operator_resources") or {}), **(step.get("resources") or {})}
    opts: dict[str, Any] = {"num_cpus": res.get("num_cpus", 1), "num_gpus": res.get("num_gpus", 0)}
    if res.get("memory"):
        opts["memory"] = int(res["memory"])
    reqs = (step.get("operator") or {}).get("requirements") or []
    # Ray installs requirements per node, from the package index pip is set up with there (PIP_INDEX_URL / pip.conf);
    # when the worker image already has every one, nothing is installed (the driver runs on the head: same image)
    if reqs and not requirements.image_covers(list(reqs)):
        opts["runtime_env"] = {"pip": list(reqs)}
    if for_actor:
        opts["max_restarts"] = 1
    else:
        opts["max_retries"] = 0  # retries are decided per item by the ledger
    return opts



_ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def clean_error(text: str, limit: int = 2000) -> str:
    """An error for people: without terminal colour codes, and for Ray's wrapped errors the cause, not the wrapper."""
    text = _ANSI.sub("", str(text or ""))
    # RayTaskError(...) repeats the remote traceback: put its last line (the real exception) first
    lines = [ln for ln in text.strip().splitlines() if ln.strip()]
    if len(lines) > 1 and ("Traceback" in text or "ray::" in text):
        text = "\n".join([lines[-1], *lines[:-1]])
    return text[:limit]

class LocalBackend:
    """Runs batches in a thread pool in this process (no Ray)."""

    def __init__(self, workers: int = 4, api=None):
        self.pool = ThreadPoolExecutor(max_workers=workers)
        self.api = api

    def submit_batch(self, step_id: str, spec: dict, items: list[dict]) -> Future:
        return self.pool.submit(host.run_batch, spec, items, None, self.api)

    def submit_partitions(self, spec: dict) -> Future:
        return self.pool.submit(host.list_partitions, spec, self.api)

    def submit_list(self, spec: dict, partition) -> Future:
        return self.pool.submit(host.list_partition, spec, partition, self.api)

    def wait(self, handles: list, timeout: float) -> list:
        done, _ = wait(handles, timeout=timeout, return_when=FIRST_COMPLETED)
        return list(done)

    def result(self, handle):
        return handle.result()

    def capacity(self, step_id: str, step: dict, in_flight: int) -> int:
        return max(0, int(step.get("max_in_flight") or step.get("replicas") or 4) - in_flight)

    def assign(self, step_id: str, step: dict, spec: dict, items: list[dict]):
        return self.submit_batch(step_id, spec, items), None

    def free(self, step_id: str, slot) -> None:
        pass

    def crashed(self, step_id: str, slot, spec: dict):
        return slot

    def lost_reason(self, slot) -> str | None:
        return None

    def take_notes(self) -> list:
        return []

    def release_step(self, step_id: str) -> None:
        pass

    def shutdown(self, hard: bool) -> None:
        self.pool.shutdown(wait=not hard, cancel_futures=hard)


class RayBackend:
    """Ray tasks for stateless steps, actor pools (model loaded once) for `ray_actors` steps.

    Actor replicas only get batches once they have started: a replica the cluster cannot place would hold its
    batches forever. Replicas that can never fit are not created; replicas that still have not started after
    ACTOR_START_SECONDS are given up and the step goes on with the ones that did (or fails if none did)."""

    def __init__(self, local: LocalBackend):
        import ray

        self.ray = ray
        self.r = host.ray_remotes()
        self.local = local  # steps with strategy `local` still run in the driver
        self.idle: dict[str, list] = {}  # started replicas without a batch
        self.actors: dict[str, list] = {}  # every live replica of the step
        self.starting: dict[str, dict] = {}  # ready() ref -> replica, until it has started
        self.since: dict[str, float] = {}  # when the step's replicas began waiting to start
        self.busy: set = set()  # replicas running a batch
        self.cannot_start: dict[str, str] = {}  # step -> why no replica could start
        self.dropped: dict = {}  # replica given up -> why (its queued batch fails with this)
        self.owner: dict = {}  # in-flight ref -> step
        self.notes: list[tuple[str, str, str]] = []  # (step, level, message) for the run log
        self.spec_refs: dict[str, Any] = {}

    def _spec_ref(self, step_id: str, spec: dict):
        if step_id not in self.spec_refs:
            self.spec_refs[step_id] = self.ray.put(spec)
        return self.spec_refs[step_id]

    def submit_partitions(self, spec: dict):
        return self.r["partitions_task"].options(**ray_options(spec["step"], False)).remote(spec)

    def submit_list(self, spec: dict, partition):
        return self.r["list_task"].options(**ray_options(spec["step"], False)).remote(spec, partition)

    def capacity(self, step_id: str, step: dict, in_flight: int) -> int:
        strategy = step.get("strategy") or "ray_tasks"
        if strategy == "local":
            return self.local.capacity(step_id, step, in_flight)
        if strategy == "ray_actors" and step_id not in self.cannot_start:
            if step_id not in self.actors:
                return 1  # pool starts on first work (GPUs are only taken when there is work)
            self._poll(step_id, step)
            if step_id not in self.cannot_start:
                return len(self.idle[step_id])
        return max(0, int(step.get("max_in_flight") or 16) - in_flight)

    @staticmethod
    def _message(started: int, wanted: int) -> str:
        return (f"ray_actors: only {started} of {wanted} replicas could start (not enough CPUs/GPUs on the cluster); "
                "lower Replicas or the CPUs per replica")

    def _fit(self, opts: dict) -> int | None:
        """How many replicas the cluster's nodes could hold if nothing else ran (None: unknown or no limit)."""
        need = {k: float(opts.get(o) or 0) for k, o in (("CPU", "num_cpus"), ("GPU", "num_gpus"), ("memory", "memory"))}
        need = {k: v for k, v in need.items() if v > 0}
        if not need:
            return None
        try:
            nodes = [n.get("Resources") or {} for n in self.ray.nodes() if n.get("Alive")]
        except Exception:  # noqa: BLE001 - unknown: let Ray place them (the start timeout still applies)
            return None
        return sum(int(min(float(r.get(k, 0)) / v for k, v in need.items()) + 1e-9) for r in nodes)

    def _new_actor(self, step_id: str, spec: dict):
        a = self.r["OperatorHost"].options(**ray_options(spec["step"], True)).remote(spec)
        if not self.starting.setdefault(step_id, {}):
            self.since[step_id] = time.time()
        self.starting[step_id][a.ready.remote()] = a
        return a

    def _start_pool(self, step_id: str, step: dict, spec: dict) -> None:
        wanted = int(step.get("replicas") or 1)
        fit = self._fit(ray_options(step, True))
        n = wanted if fit is None else min(wanted, fit)
        self.idle[step_id] = []
        self.actors[step_id] = [self._new_actor(step_id, spec) for _ in range(n)]
        if n < wanted:
            if n == 0:
                self.cannot_start[step_id] = self._message(0, wanted)
            self.notes.append((step_id, "error" if n == 0 else "warn", self._message(n, wanted)))

    def _started(self, step_id: str, actor) -> None:
        st = self.starting.get(step_id) or {}
        for ref, a in list(st.items()):
            if a == actor:
                del st[ref]

    def _others_busy(self, step_id: str) -> bool:
        """Another step of the run holds cluster resources: replicas may be waiting for it, not for a bigger cluster."""
        return any(s != step_id for s in self.owner.values()) or any(s != step_id and acts for s, acts in self.actors.items())

    def _poll(self, step_id: str, step: dict) -> None:
        st = self.starting.get(step_id)
        if not st:
            return
        ready, _ = self.ray.wait(list(st), num_returns=len(st), timeout=0)
        for ref in ready:  # also a replica whose setup failed: its batches then report that error
            a = st.pop(ref)
            if a not in self.busy and a not in self.idle[step_id]:
                self.idle[step_id].append(a)
        if not st:
            return
        if self._others_busy(step_id):
            self.since[step_id] = time.time()
            return
        limit = REQUIREMENTS_START_SECONDS if (step.get("operator") or {}).get("requirements") else 0.0
        if time.time() - self.since[step_id] < max(ACTOR_START_SECONDS, limit):
            return
        stuck = list(st.values())
        st.clear()
        started = len(self.actors[step_id]) - len(stuck)
        msg = self._message(started, int(step.get("replicas") or 1))
        for a in stuck:
            self.dropped[a] = msg
            try:
                self.ray.kill(a, no_restart=True)  # a batch queued on it fails with `msg` and is retried elsewhere
            except Exception:  # noqa: BLE001
                pass
        self.actors[step_id] = [a for a in self.actors[step_id] if a not in stuck]
        if not started:
            self.cannot_start[step_id] = msg
        self.notes.append((step_id, "error" if not started else "warn", msg))

    def assign(self, step_id: str, step: dict, spec: dict, items: list[dict]):
        strategy = step.get("strategy") or "ray_tasks"
        if strategy == "local":
            return self.local.submit_batch(step_id, spec, items), "local"
        if strategy == "ray_actors":
            if step_id not in self.actors:
                self._start_pool(step_id, step, spec)
            if step_id in self.cannot_start:  # fail now (permanently) instead of waiting forever
                done: Future = Future()
                done.set_result([{"key": it["key"], "status": "failed", "error": self.cannot_start[step_id], "permanent": True}
                                 for it in items])
                return done, "local"
            # the first batch goes to the first replica (most likely placed first); later ones only to started replicas
            actor = self.idle[step_id].pop() if self.idle[step_id] else self.actors[step_id][0]
            self.busy.add(actor)
            ref = actor.run.remote(items)
            self.owner[ref] = step_id
            return ref, actor
        ref = self.r["run_batch_task"].options(**ray_options(step, False)).remote(self._spec_ref(step_id, spec), items)
        self.owner[ref] = step_id
        return ref, None

    def free(self, step_id: str, slot) -> None:
        if slot is None or slot == "local" or step_id not in self.idle:
            return
        self.busy.discard(slot)
        if slot in self.actors.get(step_id, []):  # not given up or replaced meanwhile
            self._started(step_id, slot)  # it ran a batch, so it has started
            self.idle[step_id].append(slot)

    def crashed(self, step_id: str, slot, spec: dict):
        if slot is None or slot == "local":
            return slot
        self.busy.discard(slot)
        if slot in self.dropped:  # never started: not replaced
            return None
        try:
            self.ray.kill(slot, no_restart=True)
        except Exception:  # noqa: BLE001
            pass
        self.actors[step_id] = [a for a in self.actors.get(step_id, []) if a != slot]
        self._started(step_id, slot)
        if step_id in self.idle:
            self.actors[step_id].append(self._new_actor(step_id, spec))  # gets batches once it has started
        return None

    def lost_reason(self, slot) -> str | None:
        return self.dropped.get(slot) if slot is not None and slot != "local" else None

    def take_notes(self) -> list:
        notes, self.notes = self.notes, []
        return notes

    def wait(self, handles: list, timeout: float) -> list:
        local = [h for h in handles if isinstance(h, Future)]
        remote = [h for h in handles if not isinstance(h, Future)]
        done = [h for h in local if h.done()]
        if remote:
            ready, _ = self.ray.wait(remote, num_returns=len(remote), timeout=timeout if not done else 0)
            done += ready
        elif local and not done:
            done = self.local.wait(local, timeout)
        return done

    def result(self, handle):
        if isinstance(handle, Future):
            return handle.result()
        self.owner.pop(handle, None)
        return self.ray.get(handle)

    def release_step(self, step_id: str) -> None:
        for a in self.actors.pop(step_id, []):
            self.busy.discard(a)
            try:
                self.ray.kill(a)
            except Exception:  # noqa: BLE001
                pass
        for d in (self.idle, self.starting, self.since, self.cannot_start):
            d.pop(step_id, None)

    def shutdown(self, hard: bool) -> None:
        for sid in list(self.actors):
            self.release_step(sid)
        self.owner.clear()
        self.local.shutdown(hard)


class Driver:
    def __init__(self, api, run_id: str, use_ray: bool = True):
        self.api, self.run_id = api, run_id
        self.worker = f"driver-{socket.gethostname()}-{uuid.uuid4().hex[:6]}"
        ctx = api.context(run_id)
        self.ctx = ctx
        self.steps: dict = ctx["steps"]
        self.order: list[str] = topo_order(self.steps)
        self.specs = {
            sid: {"run_id": run_id, "step_id": sid, "run_root": ctx["run_root"], "step": s, "storage": ctx["storage"],
                  "datasources": ctx.get("datasources") or {}, "run_params": ctx.get("params") or {},
                  **({"search_node": ctx["search_node"]} if ctx.get("search_node") else {})}
            for sid, s in self.steps.items()
        }
        local = LocalBackend(workers=int(os.environ.get("IDFP_LOCAL_WORKERS", "4")), api=api)
        self.backend = RayBackend(local) if use_ray else local
        self.in_flight: dict[Any, tuple[str, Any, list | None, str]] = {}
        self.listing: dict[str, set] = {}
        self.listed: set[str] = set(ctx.get("listed_steps") or [])
        self.logbuf: list[dict] = []

    # ------------------------------------------------------------ logging

    def log(self, msg: str, step: str | None = None, level: str = "info") -> None:
        getattr(log, level if level != "warn" else "warning")(f"[{self.run_id}{'/' + step if step else ''}] {msg}")
        self.logbuf.append({"step": step, "level": level, "msg": msg, "ts": time.time()})

    def flush_logs(self) -> None:
        if self.logbuf:
            buf, self.logbuf = self.logbuf, []
            try:
                self.api.log(self.run_id, buf)
            except Exception:  # noqa: BLE001 - logs are best effort
                pass

    # ------------------------------------------------------------ feeding work

    def _count(self, sid: str) -> int:
        return sum(1 for v in self.in_flight.values() if v[0] == sid and v[3] == "batch")

    def _start_listing(self, sid: str) -> None:
        if sid in self.listing or sid in self.listed:
            return
        spec = self.specs[sid]
        parts = self.backend.result(self.backend.submit_partitions(spec))
        self.listing[sid] = set()
        self.log(f"listing {len(parts)} partition(s)", sid)
        for p in parts:
            h = self.backend.submit_list(spec, p)
            self.listing[sid].add(h)
            self.in_flight[h] = (sid, None, None, "listing")
        if not parts:
            self.api.mark_listed(self.run_id, sid)
            self.listed.add(sid)

    def _fill(self, sid: str) -> None:
        step = self.steps[sid]
        if step.get("shape") == "source":
            self._start_listing(sid)
            return
        batch_size = int(step.get("batch_size") or 8)
        while True:
            cap = self.backend.capacity(sid, step, self._count(sid))
            if cap <= 0:
                return
            items = self.api.claim(self.run_id, sid, batch_size, self.worker)
            if not items:
                return
            handle, slot = self.backend.assign(sid, step, self.specs[sid], items)
            self.in_flight[handle] = (sid, slot, items, "batch")

    # ------------------------------------------------------------ collecting

    def _collect(self, handle) -> None:
        sid, slot, items, kind = self.in_flight.pop(handle)
        if kind == "listing":
            try:
                found = self.backend.result(handle)
                self.api.add_source_items(self.run_id, sid, found)
            except Exception as exc:  # noqa: BLE001
                self.log(f"listing failed: {exc}", sid, "error")
                raise
            self.listing[sid].discard(handle)
            if not self.listing[sid]:
                self.api.mark_listed(self.run_id, sid)
                self.listed.add(sid)
                self.log("listing complete", sid)
            return
        try:
            results = self.backend.result(handle)
        except Exception as exc:  # noqa: BLE001 - worker crashed (OOM, node lost): every item of the batch failed
            why = self.backend.lost_reason(slot) or clean_error(f"worker crashed: {exc!r}")
            results = [{"key": it["key"], "status": "failed", "error": why[:2000]} for it in items or []]
            slot = self.backend.crashed(sid, slot, self.specs[sid])
        self.backend.free(sid, slot)
        counts = self.api.report(self.run_id, sid, self.worker, results)
        if counts.get("failed") or counts.get("retry"):
            self.log(f"batch: {counts}", sid, "warn")

    # ------------------------------------------------------------ main loop

    def run(self) -> str:
        self.api.set_status(self.run_id, "running")
        self.log(f"driver {self.worker} started ({'ray' if isinstance(self.backend, RayBackend) else 'local'} backend)")
        last_beat = 0.0
        ctl: dict = {"pause": False, "cancel": False, "open_steps": list(self.steps)}
        try:
            while True:
                if time.time() - last_beat > 1.0:
                    ctl = self.api.heartbeat(self.run_id, self.worker)
                    last_beat = time.time()
                    self.flush_logs()
                if ctl.get("cancel"):
                    return self._stop("cancelled", hard=True)
                open_steps = set(ctl.get("open_steps") or [])
                if not ctl.get("pause"):
                    for sid in self.order:
                        if sid in open_steps:
                            self._fill(sid)
                for sid, level, msg in self.backend.take_notes():
                    self.log(msg, sid, level)
                if not self.in_flight:
                    if ctl.get("pause"):
                        return self._stop("paused", hard=False)
                    ctl = self.api.heartbeat(self.run_id, self.worker)
                    last_beat = time.time()
                    if not ctl.get("open_steps"):
                        self.backend.shutdown(hard=False)
                        res = self.api.finish(self.run_id, self.worker)
                        self.log(f"run finished: {res.get('status')}")
                        self.flush_logs()
                        return res.get("status", "succeeded")
                    time.sleep(0.5)  # waiting for upstream work
                    continue
                for h in self.backend.wait(list(self.in_flight), timeout=1.0):
                    self._collect(h)
                for sid in list(getattr(self.backend, "actors", {})):
                    if sid not in open_steps and not any(v[0] == sid for v in self.in_flight.values()):
                        self.backend.release_step(sid)  # free GPUs as soon as a step is finished
        except Exception as exc:
            self.log(clean_error(f"driver error: {type(exc).__name__}: {exc}", 4000), level="error")
            self.flush_logs()
            if isinstance(exc, ControlPlaneUnreachable):
                # not the run's fault: leave it running; once the API notices this driver is gone (no heartbeat) it
                # starts a new one, which goes on where the ledger says (nothing finished is lost)
                raise
            try:
                self.api.release(self.run_id, self.worker)
                self.api.set_status(self.run_id, "failed", clean_error(f"driver error: {exc}"))
            except Exception:  # noqa: BLE001
                pass
            raise

    def _stop(self, status: str, hard: bool) -> str:
        if hard:
            self.api.release(self.run_id, self.worker)
            self.in_flight.clear()
        self.backend.shutdown(hard=hard)
        self.api.set_status(self.run_id, status)
        self.log(f"run {status}")
        self.flush_logs()
        return status


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    ap = argparse.ArgumentParser(description="IDCP run driver")
    ap.add_argument("--run", required=True)
    ap.add_argument("--no-ray", action="store_true", help="run every step in-process (development)")
    args = ap.parse_args()
    from .api_client import ApiClient

    api = ApiClient(os.environ["IDFP_API_URL"], os.environ["IDFP_WORKER_TOKEN"])
    use_ray = not args.no_ray
    if use_ray:
        import ray

        ray.init(address=os.environ.get("RAY_ADDRESS", "auto"), log_to_driver=True)
    Driver(api, args.run, use_ray=use_ray).run()


if __name__ == "__main__":
    main()
