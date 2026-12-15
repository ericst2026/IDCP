"""Makes the example table folders the seed copies into cold storage (runtime/seed/data/tables):

  products-parquet/   a product catalogue as 3 Parquet files (2 row groups each)
  tickets-orc/        maintenance tickets as 3 ORC files

They show content search on a folder of table files: the folder is one dataset, each row is a search result.
The files are in the repository, so the seed needs no Python and works without internet; run this again only to
change them:

  runtime/.venv/Scripts/python.exe tools/make_example_tables.py      (Windows)
  runtime/.venv/bin/python tools/make_example_tables.py              (Linux)

The values are made up, from fixed word lists and a fixed random seed (the same files every time).
"""
from __future__ import annotations

import datetime as dt
import pathlib
import random
import sys

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "runtime"))
from idfp.records import orc_module  # noqa: E402 - ORC needs the time zone files (on Windows: the tzdata package)

orc = orc_module()
OUT = ROOT / "runtime" / "seed" / "data" / "tables"
FILES = 3
ROWS = 200  # per file
START = dt.datetime(2026, 1, 5, 8, 0, tzinfo=dt.timezone.utc)

MATERIALS = ["titanium", "ceramic", "bamboo", "walnut", "aluminium", "linen", "copper", "graphite", "cork", "porcelain"]
PRODUCTS = ["kettle", "desk lamp", "backpack", "notebook", "water bottle", "headphones", "chair", "tea set", "keyboard", "umbrella"]
FEATURES = ["waterproof", "foldable", "rechargeable", "dishwasher safe", "lightweight", "noise cancelling", "hand made",
            "stackable", "insulated", "adjustable"]
CATEGORIES = ["kitchen", "office", "travel", "audio", "furniture", "outdoor"]

DEVICES = ["pump", "conveyor", "compressor", "boiler", "printer", "router", "elevator", "generator", "chiller", "scanner"]
PROBLEMS = ["overheating", "vibration", "oil leak", "firmware crash", "paper jam", "loud noise", "power loss",
            "sensor drift", "belt slipping", "pressure drop"]
ACTIONS = ["replaced the bearing", "updated the firmware", "tightened the belt", "cleaned the filter", "reset the controller",
           "recalibrated the sensor", "replaced the fuse", "sealed the valve", "lubricated the gears", "ordered a spare part"]
PRIORITIES = ["low", "normal", "high", "urgent"]
STATUSES = ["open", "in progress", "waiting for parts", "closed"]


def products(rng: random.Random, n: int, first_id: int) -> pa.Table:
    rows = []
    for i in range(n):
        m, p, f1, f2 = rng.choice(MATERIALS), rng.choice(PRODUCTS), *rng.sample(FEATURES, 2)
        pid = first_id + i
        rows.append({
            "product_id": pid,
            "sku": f"SKU-{pid:05d}",
            "name": f"{m.capitalize()} {p}",
            "category": rng.choice(CATEGORIES),
            "description": f"A {f1} {p} made of {m}. It is {f2} and comes with a two year warranty.",
            "price": round(rng.uniform(4, 400), 2),
            "in_stock": rng.randint(0, 500),
            "tags": [m, f1, f2],
            "updated_at": START + dt.timedelta(hours=pid),
        })
    return pa.Table.from_pylist(rows, schema=pa.schema([
        ("product_id", pa.int64()), ("sku", pa.string()), ("name", pa.string()), ("category", pa.string()),
        ("description", pa.string()), ("price", pa.float64()), ("in_stock", pa.int32()), ("tags", pa.list_(pa.string())),
        ("updated_at", pa.timestamp("ms", tz="UTC")),
    ]))


def tickets(rng: random.Random, n: int, first_id: int) -> pa.Table:
    rows = []
    for i in range(n):
        tid = first_id + i
        device, problem, action = rng.choice(DEVICES), rng.choice(PROBLEMS), rng.choice(ACTIONS)
        opened = START + dt.timedelta(minutes=37 * tid)
        status = rng.choice(STATUSES)
        rows.append({
            "ticket_id": tid,
            "device": f"{device}-{rng.randint(1, 40):02d}",
            "subject": f"{device.capitalize()} reports {problem}",
            "notes": f"The {device} showed {problem} during the morning check. The technician {action}"
                     f" and will look at it again after {rng.randint(1, 14)} days.",
            "priority": rng.choice(PRIORITIES),
            "status": status,
            "hours_spent": round(rng.uniform(0.25, 12), 2),
            "opened_at": opened,
            "closed_at": opened + dt.timedelta(hours=rng.randint(1, 96)) if status == "closed" else None,
        })
    return pa.Table.from_pylist(rows, schema=pa.schema([
        ("ticket_id", pa.int64()), ("device", pa.string()), ("subject", pa.string()), ("notes", pa.string()),
        ("priority", pa.string()), ("status", pa.string()), ("hours_spent", pa.float64()),
        ("opened_at", pa.timestamp("ms", tz="UTC")), ("closed_at", pa.timestamp("ms", tz="UTC")),
    ]))


def main() -> None:
    rng = random.Random(20260105)
    for folder in ("products-parquet", "tickets-orc"):
        (OUT / folder).mkdir(parents=True, exist_ok=True)
        for old in (OUT / folder).iterdir():
            old.unlink()
    for k in range(FILES):
        first = 1 + k * ROWS
        pq.write_table(products(rng, ROWS, first), OUT / "products-parquet" / f"part-{k:04d}.parquet",
                       row_group_size=ROWS // 2, compression="snappy")
        orc.write_table(tickets(rng, ROWS, first), OUT / "tickets-orc" / f"part-{k:04d}.orc", compression="zlib")
    for f in sorted(OUT.rglob("*.*")):
        print(f"{f.relative_to(OUT)}  {f.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
