"""Check rules (data catalog): warning limits, expression rules (parsed, never run as Python) and whole-dataset
checks, inside an SQL database (SQLite here; PostgreSQL when IDFP_TEST_PG is reachable) or by reading the rows."""

from __future__ import annotations

import os
import socket
import sqlite3
import uuid

import pytest

from idfp.checkexpr import Aggregator, ExprError, evaluate, parse_dataset, parse_row, validate
from idfp.profile import run, run_job
from idfp.records import write_rows
from idfp.storage import Storage, make_uri

ROWS = [
    {"id": 1, "status": "paid", "amount": 120, "text": "Thanks, it works."},
    {"id": 2, "status": "paid", "amount": -5, "text": ""},
    {"id": 3, "status": "refunded", "amount": 40, "text": "Call me at 0123 456 789"},
    {"id": 3, "status": "lost", "amount": 3000, "text": "ok"},
]


@pytest.fixture()
def st(tmp_path):
    os.makedirs(tmp_path / "cold")
    return Storage({"cold": {"name": "cold", "kind": "posix", "posix": {"path": str(tmp_path / "cold")}}})


def _items(st, rows=ROWS):
    uri = make_uri("cold", "t/part-0.jsonl")
    st.write_atomic(uri, write_rows(rows, "jsonl"))
    return [uri]


def _checks(st, checks, rows=ROWS):
    return run_job({"id": "j", "items": _items(st, rows), "checks": checks}, st, {})["checks"]


# ---------------------------------------------------------------- warning and error limits in one check

def test_two_levels_report_the_level_hit(st):
    got = _checks(st, [
        {"check": "min_rows", "args": {"min": 1}, "warn": {"min": 10}},           # 4 rows: warning
        {"check": "min_rows", "args": {"min": 5}, "warn": {"min": 10}},           # error
        {"check": "min_rows", "args": {"min": 1}, "warn": {"min": 3}},            # pass
        {"check": "max_empty", "args": {"field": "text", "ratio": 0.3}, "warn": {"ratio": 0.1}},  # 25 %: warning
        {"check": "range", "args": {"field": "amount", "min": -10, "max": 5000}, "warn": {"max": 1000}},  # 3000: warning
        {"check": "max_empty", "args": {"field": "text", "ratio": 0.3}},           # one level: unchanged
    ])
    assert [(g["status"], g["severity"], g.get("level")) for g in got] == [
        ("fail", "warn", "warn"), ("fail", "error", "error"), ("pass", "error", None), ("fail", "warn", "warn"),
        ("fail", "warn", "warn"), ("pass", "error", None)]
    assert got[0]["detail"] == "4 rows (at least 1; warning below 10)"
    assert "1 outside the warning limits" in got[4]["detail"] and got[4]["bad"] == 0


# ---------------------------------------------------------------- expressions: parsed, never run

def test_row_rule_counts_failing_rows_and_limits_apply(st):
    rule = {"check": "expr_row", "args": {"expression": "amount >= 0 and status in ['paid', 'refunded']"}}
    strict, tolerant = _checks(st, [rule, {**rule, "args": {**rule["args"], "ratio": 0.6}, "warn": {"ratio": 0.4}}])
    assert strict["status"] == "fail" and strict["bad"] == 2 and "2 of 4 rows not meeting the condition" in strict["detail"]
    assert (tolerant["status"], tolerant["severity"]) == ("fail", "warn")


def test_dataset_rule_over_aggregates(st):
    ok, bad, typo = _checks(st, [
        {"check": "expr_agg", "args": {"expression": "count() >= 4 and share(status == 'paid') between 0.5 and 1 and max(amount) > 1000"}},
        {"check": "expr_agg", "args": {"expression": "count_distinct(id) == count()"}},
        {"check": "expr_agg", "args": {"expression": "null_count(txt) == 0"}},
    ])
    assert ok["status"] == "pass" and "count() = 4" in ok["detail"]
    assert bad["status"] == "fail" and "count_distinct(id) = 3" in bad["detail"]
    assert typo["status"] == "error" and 'field "txt" not found' in typo["detail"]


def test_aggregate_values():
    n = parse_dataset("avg(amount) > 0 and min(amount) < 0 and sum(amount) == 3155 and null_count(text) == 1")
    a = Aggregator(n)
    for r in ROWS:
        a.row(r)
    v = a.values()
    assert v["avg(amount)"] == 788.75 and v["min(amount)"] == -5 and evaluate(n, v) is True
    # no rows: averages and shares have no value, so comparisons with them are false
    empty = Aggregator(parse_dataset("avg(amount) > 0 or share(status == 'x') >= 0"))
    assert evaluate(empty.node, empty.values()) is False


@pytest.mark.parametrize("text", [
    "__import__('os').system('id') > 0", "().__class__.__bases__", "count() > 1; import os", "eval('1') > 0",
    "count() >= 1 and lambda: 1", "count() > 1 or exec", "sum(amount) > `id`", "(" * 200 + "count() > 0" + ")" * 200,
    "count() > " + "1+" * 5000 + "1", "share(status == 'x' or __import__('os')) > 0", "",
])
def test_malicious_or_broken_expressions_are_refused(text):
    r = validate("dataset", text)
    assert "error" in r and isinstance(r["pos"], int)


def test_messages_point_at_the_position():
    with pytest.raises(ExprError) as e:
        parse_dataset("count() >= 1 and frob(x) > 2")
    assert e.value.pos == 17 and "position 18" in str(e.value)
    with pytest.raises(ExprError) as e:
        parse_row("amount > 0 and status = 'paid'")
    assert e.value.pos == 15
    assert validate("row", "amount > params.limit")["error"].startswith("params.limit")
    assert validate("dataset", "count()")["error"].startswith("the expression must be a condition")


# ---------------------------------------------------------------- the whole dataset, inside the database

CHECKS = [
    {"check": "min_rows", "args": {"min": 1}, "warn": {"min": 10}},
    {"check": "not_null", "args": {"field": "text"}},
    {"check": "unique", "args": {"field": "id"}},
    {"check": "in_set", "args": {"field": "status", "values": ["paid", "refunded"]}},
    {"check": "range", "args": {"field": "amount", "min": 0, "max": 1000}},
    {"check": "text_length", "args": {"field": "text", "min": 3}},
    {"check": "expr_row", "args": {"expression": "amount >= 0"}},
    {"check": "expr_agg", "args": {"expression": "count_distinct(id) == count()"}},
    {"check": "max_pii", "args": {"ratio": 0}},  # not answerable in SQL: the rows are read
    {"check": "not_null", "args": {"field": "nope"}},
]
WANT = [("fail", "warn"), "fail", "fail", "fail", "fail", "fail", "fail", "fail", "fail", "error"]


def _judge(out):
    got = [r["status"] if not isinstance(w, tuple) else (r["status"], r["severity"]) for r, w in zip(out["checks"], WANT)]
    assert got == WANT, out["checks"]
    assert out["rows"] == 4
    by = {c["check"]: c for c in out["checks"]}
    assert by["unique"]["bad"] == 1 and by["range"]["bad"] == 2 and by["expr_row"]["bad"] == 1
    assert by["unique"].get("in_database") is True and by["max_pii"].get("in_database") is None


def test_whole_table_in_sqlite(tmp_path, st):
    path = str(tmp_path / "shop.db")
    con = sqlite3.connect(path)
    con.execute("create table orders (id integer, status text, amount integer, text text)")
    con.executemany("insert into orders values (?, ?, ?, ?)", [(r["id"], r["status"], r["amount"], r["text"]) for r in ROWS])
    con.commit()
    con.close()
    ds = {"shop": {"name": "shop", "connector": "sqlite", "settings": {"path": path}}}
    out = run({"datasources": ds, "jobs": [{"id": "x", "source": {"kind": "table", "datasource": "shop", "target": "orders"}, "checks": CHECKS}]})["x"]
    _judge(out)
    missing = run({"datasources": ds, "jobs": [{"id": "x", "source": {"kind": "table", "datasource": "shop", "target": "nothing"}, "checks": CHECKS[:2]}]})["x"]
    assert all(c["status"] == "error" and "cannot be read" in c["detail"] for c in missing["checks"])


def test_whole_folder_reads_every_file(st):
    st.write_atomic(make_uri("cold", "shop/a.jsonl"), write_rows(ROWS[:2], "jsonl"))
    st.write_atomic(make_uri("cold", "shop/sub/b.jsonl"), write_rows(ROWS[2:], "jsonl"))
    out = run({"storage": {"cold": st.cfg("cold")}, "jobs": [{"id": "f", "source": {"kind": "folder", "backend": "cold", "prefix": "shop"},
                                                              "checks": [{"check": "min_rows", "args": {"min": 4}}]}]})["f"]
    assert out["checks"][0]["status"] == "pass" and out["items_listed"] == 2


PG = os.environ.get("IDFP_TEST_PG", "127.0.0.1:55301/tcdb?user=tc&password=tcpass123")


def _pg_cfg():
    hostport, _, rest = PG.partition("/")
    host, _, port = hostport.partition(":")
    db, _, q = rest.partition("?")
    kv = dict(p.split("=", 1) for p in q.split("&") if "=" in p)
    try:
        socket.create_connection((host, int(port or 5432)), timeout=2).close()
    except OSError:
        pytest.skip(f"no PostgreSQL at {hostport}")
    return {"name": "pg", "connector": "postgresql", "settings": {"host": host, "port": int(port or 5432), "database": db,
            "username": kv.get("user"), "password": kv.get("password"), "_mode": "fields"}}


def test_whole_table_in_postgresql():
    from idfp import connectors

    cfg = _pg_cfg()
    table = f"tmp_checks_{uuid.uuid4().hex[:8]}"
    conn = connectors.build(cfg)
    try:
        conn.execute(f"create table {table} (id integer, status text, amount numeric, text text)")
        conn.execute(f"insert into {table} values (:id, :status, :amount, :text)", ROWS)
        out = run({"datasources": {"pg": cfg}, "jobs": [{"id": "x", "source": {"kind": "table", "datasource": "pg", "target": table}, "checks": CHECKS}]})["x"]
        _judge(out)
        agg = run({"datasources": {"pg": cfg}, "jobs": [{"id": "x", "source": {"kind": "table", "datasource": "pg", "target": table},
                   "checks": [{"check": "expr_agg", "args": {"expression": "avg(amount) between 700 and 800 and share(status == 'paid') == 0.5"}}]}]})["x"]
        assert agg["checks"][0]["status"] == "pass", agg
    finally:
        conn.execute(f"drop table if exists {table}")
        conn.close()
