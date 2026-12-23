"""Prometheus metrics (optional) + periodic stdout throughput log."""

from __future__ import annotations

import time


class Metrics:
    def __init__(self, port: int | None, labels: dict[str, str]):
        self.docs = self.tokens = self.padded = self.batches = self.tasks = 0
        self._last = (time.time(), 0, 0)
        self._prom = None
        if port:
            try:
                from prometheus_client import Counter, Gauge, start_http_server

                start_http_server(port)
                ln = list(labels)
                self._prom = dict(
                    docs=Counter("tc_docs_total", "documents classified", ln).labels(**labels),
                    tokens=Counter("tc_tokens_total", "real (non-pad) tokens", ln).labels(**labels),
                    padded=Counter("tc_padded_tokens_total", "tokens incl. padding", ln).labels(**labels),
                    batches=Counter("tc_batches_total", "GPU batches", ln).labels(**labels),
                    tasks=Counter("tc_tasks_total", "tasks written", ln).labels(**labels),
                    queue=Gauge("tc_prefetch_queue", "batches waiting for the GPU", ln).labels(**labels),
                    gpu_busy=Gauge("tc_gpu_busy_ratio", "fraction of wall time GPU loop was not waiting for data", ln).labels(**labels),
                )
            except Exception as e:  # noqa: BLE001
                print(f"[metrics] prometheus disabled: {e!r}", flush=True)

    def batch(self, docs: int, tokens: int, padded: int) -> None:
        self.docs += docs
        self.tokens += tokens
        self.padded += padded
        self.batches += 1
        if self._prom:
            self._prom["docs"].inc(docs)
            self._prom["tokens"].inc(tokens)
            self._prom["padded"].inc(padded)
            self._prom["batches"].inc()

    def task_done(self) -> None:
        self.tasks += 1
        if self._prom:
            self._prom["tasks"].inc()

    def gauges(self, queue_size: int, busy: float) -> None:
        if self._prom:
            self._prom["queue"].set(queue_size)
            self._prom["gpu_busy"].set(busy)

    def report(self, prefix: str, queue_size: int, busy: float) -> str:
        now = time.time()
        t0, d0, k0 = self._last
        dt = max(now - t0, 1e-6)
        self._last = (now, self.docs, self.tokens)
        pad_eff = self.tokens / max(self.padded, 1)
        return (
            f"{prefix} docs/s={(self.docs - d0) / dt:,.0f} tok/s={(self.tokens - k0) / dt:,.0f} "
            f"total_docs={self.docs:,} tasks={self.tasks} pad_eff={pad_eff:.3f} "
            f"prefetch={queue_size} gpu_busy={busy:.2f}"
        )
