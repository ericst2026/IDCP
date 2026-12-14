"""Cloud connectors against real accounts. Credentials come from runtime/tests/cloud.env (copy cloud.env.example; the file is
git-ignored). A service whose values are empty is skipped. Every test creates its own idfp_test_* table / index / sheet tab
and removes it afterwards.
"""

from __future__ import annotations

import os
import pathlib
import time
import uuid

import pytest

from idfp import connectors
from test_connectors_live import ROWS, contract

ENV_FILE = pathlib.Path(__file__).with_name("cloud.env")


def _load_env() -> dict:
    env = {}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line = line.split(" #")[0].strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return {**env, **{k: v for k, v in os.environ.items() if k in env and v}}


ENV = _load_env()


@pytest.fixture(autouse=True)
def _untested_on(monkeypatch):
    # these connectors are hidden until they pass here (connectors.UNTESTED)
    monkeypatch.setenv("IDFP_UNTESTED_CONNECTORS", "1")


def has(*keys):
    missing = [k for k in keys if not ENV.get(k)]
    return pytest.mark.skipif(bool(missing), reason=f"set {', '.join(missing)} in tests/cloud.env")


def _file(key):
    return pathlib.Path(ENV[key]).read_text(encoding="utf-8")


def _name(prefix="idfp_test"):
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _drop(cfg, sql):
    c = connectors.build(cfg)
    try:
        c.execute(sql)
    finally:
        c.close()


@has("SNOWFLAKE_ACCOUNT", "SNOWFLAKE_USER", "SNOWFLAKE_PASSWORD", "SNOWFLAKE_DATABASE")
def test_snowflake():
    cfg = {"name": "sf", "connector": "snowflake", "settings": {
        "account": ENV["SNOWFLAKE_ACCOUNT"], "username": ENV["SNOWFLAKE_USER"], "password": ENV["SNOWFLAKE_PASSWORD"],
        "warehouse": ENV.get("SNOWFLAKE_WAREHOUSE"), "database": ENV["SNOWFLAKE_DATABASE"], "schema": ENV.get("SNOWFLAKE_SCHEMA") or "PUBLIC",
        "role": ENV.get("SNOWFLAKE_ROLE"), "_mode": "fields"}}
    t = _name()
    try:
        contract(cfg, t, compare="id")
    finally:
        _drop(cfg, f"DROP TABLE IF EXISTS {t}")


@has("BIGQUERY_PROJECT", "BIGQUERY_CREDENTIALS_FILE")
def test_bigquery():
    ds = ENV.get("BIGQUERY_DATASET") or "idfp_test"
    cfg = {"name": "bq", "connector": "bigquery", "settings": {"project": ENV["BIGQUERY_PROJECT"], "dataset": ds,
                                                               "location": ENV.get("BIGQUERY_LOCATION") or "US",
                                                               "credentials_json": _file("BIGQUERY_CREDENTIALS_FILE")}}
    from google.cloud import bigquery
    from google.oauth2 import service_account
    import json

    creds = service_account.Credentials.from_service_account_info(json.loads(cfg["settings"]["credentials_json"]))
    bigquery.Client(project=ENV["BIGQUERY_PROJECT"], credentials=creds).create_dataset(
        bigquery.Dataset(f"{ENV['BIGQUERY_PROJECT']}.{ds}"), exists_ok=True)
    t = _name()
    try:
        contract(cfg, t)
    finally:
        _drop(cfg, f"DROP TABLE IF EXISTS `{ds}.{t}`")


@has("DATABRICKS_HOST", "DATABRICKS_HTTP_PATH", "DATABRICKS_TOKEN")
def test_databricks():
    cfg = {"name": "dbx", "connector": "databricks", "settings": {
        "host": ENV["DATABRICKS_HOST"], "http_path": ENV["DATABRICKS_HTTP_PATH"], "token": ENV["DATABRICKS_TOKEN"],
        "catalog": ENV.get("DATABRICKS_CATALOG") or "workspace", "schema": ENV.get("DATABRICKS_SCHEMA") or "default"}}
    t = _name()
    try:
        contract(cfg, t, tries=10)
    finally:
        _drop(cfg, f"DROP TABLE IF EXISTS {t}")


@has("REDSHIFT_HOST", "REDSHIFT_USER", "REDSHIFT_PASSWORD")
def test_redshift():
    cfg = {"name": "rs", "connector": "redshift", "settings": {
        "host": ENV["REDSHIFT_HOST"], "port": int(ENV.get("REDSHIFT_PORT") or 5439), "database": ENV.get("REDSHIFT_DATABASE") or "dev",
        "username": ENV["REDSHIFT_USER"], "password": ENV["REDSHIFT_PASSWORD"], "params": "sslmode=require", "_mode": "fields"}}
    t = _name()
    try:
        contract(cfg, t, tries=5)
    finally:
        _drop(cfg, f"DROP TABLE IF EXISTS {t}")


@has("SALESFORCE_USERNAME", "SALESFORCE_PASSWORD")
def test_salesforce():
    cfg = {"name": "sf", "connector": "salesforce", "settings": {
        "username": ENV["SALESFORCE_USERNAME"], "password": ENV["SALESFORCE_PASSWORD"],
        "security_token": ENV.get("SALESFORCE_SECURITY_TOKEN") or "", "domain": ENV.get("SALESFORCE_DOMAIN") or "login"}}
    c = connectors.build(cfg)
    assert c.test()["state"] == "up"
    assert any(e["name"] == "Account" for e in c.browse(None))
    tag = _name("IDFP")
    rows = [{"Name": f"{tag} {i}", "Description": "created by the IDFP connector test"} for i in range(5)]
    assert c.write({"target": "Account"}, rows) == 5
    got = [r for p in c.pages({"target": "Account", "query": f"SELECT Id, Name FROM Account WHERE Name LIKE '{tag}%'"}) for r in p]
    try:
        assert sorted(r["Name"] for r in got) == sorted(r["Name"] for r in rows)
    finally:
        c.sf().bulk.Account.delete([{"Id": r["Id"]} for r in got])


@has("GSHEETS_SPREADSHEET", "GSHEETS_CREDENTIALS_FILE")
def test_google_sheets():
    cfg = {"name": "gs", "connector": "google_sheets", "settings": {"spreadsheet": ENV["GSHEETS_SPREADSHEET"],
                                                                    "credentials_json": _file("GSHEETS_CREDENTIALS_FILE")}}
    c = connectors.build(cfg)
    assert c.test()["state"] == "up"
    tab = _name()
    book = c.book()
    ws = book.add_worksheet(tab, rows=50, cols=10)
    try:
        assert c.write({"target": tab}, ROWS) == 23
        rows = [r for p in c.partitions({"target": tab}) for r in c.read(p)]
        assert sorted(int(r["id"]) for r in rows) == list(range(23))
        assert any(e["name"] == tab for e in c.browse(None))
    finally:
        book.del_worksheet(ws)


@has("PINECONE_API_KEY")
def test_pinecone():
    from pinecone import Pinecone, ServerlessSpec

    pc = Pinecone(api_key=ENV["PINECONE_API_KEY"])
    idx = f"idfp-test-{uuid.uuid4().hex[:6]}"
    pc.create_index(idx, dimension=3, metric="cosine", spec=ServerlessSpec(cloud="aws", region="us-east-1"))
    try:
        cfg = {"name": "pc", "connector": "pinecone", "settings": {"api_key": ENV["PINECONE_API_KEY"], "namespace": "t"}}
        c = connectors.build(cfg)
        assert c.test()["state"] == "up"
        rows = [{**r, "vector": [float(r["id"]) + 1, 1.0, 0.5]} for r in ROWS]
        assert c.write({"target": idx, "key": ["id"]}, rows) == 23
        for _ in range(30):   # serverless indexes are eventually consistent
            got = [r for p in c.pages({"target": idx}) for r in p]
            if len(got) == 23:
                break
            time.sleep(2)
        assert sorted(int(r["id"]) for r in got) == list(range(23))
    finally:
        pc.delete_index(idx)
