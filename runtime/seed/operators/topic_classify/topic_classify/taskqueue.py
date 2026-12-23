"""Task queue inside one GPU actor (IDCP). It replaces the Redis / static-manifest queues of topic_classify: IDCP
hands the actor its tasks (items), the actor puts them in this queue, and its tokenizer processes pull them with the
same claim / complete / fail calls as before. Retries and progress are IDCP's (the run's ledger)."""

from __future__ import annotations


class LocalTaskQueue:
    """The tokenizer-process side. ``tasks``: tasks to claim (None = stop); ``acks``: what happened to them."""

    def __init__(self, tasks, acks, wid: int):
        self.tasks, self.acks, self.wid = tasks, acks, wid

    def claim(self, worker: str) -> dict | None:
        task = self.tasks.get()
        if task is not None:
            self.acks.put(("claimed", task["id"], self.wid))
        return task

    def complete(self, task_id: str) -> None:
        self.acks.put(("complete", task_id, self.wid))

    def fail(self, task_id: str, err: str) -> None:
        self.acks.put(("fail", task_id, err[:2000]))
