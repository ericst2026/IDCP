"""Step-graph helpers the driver needs (the control plane owns full spec validation)."""

from __future__ import annotations


def inputs_of(step: dict) -> list[str]:
    ins = step.get("inputs") or []
    if isinstance(ins, str):
        return [ins]
    if isinstance(ins, dict):
        return list(ins.values())
    return list(ins)


def topo_order(steps: dict) -> list[str]:
    """Upstream steps first."""
    order: list[str] = []
    state: dict[str, str] = {}

    def visit(sid: str) -> None:
        if state.get(sid) == "done":
            return
        if state.get(sid) == "visiting":
            raise ValueError(f"cycle at step {sid}")
        state[sid] = "visiting"
        for u in inputs_of(steps[sid]):
            if u in steps:
                visit(u)
        state[sid] = "done"
        order.append(sid)

    for sid in steps:
        visit(sid)
    return order
