"""APIs and SaaS: generic REST/JSON API, GraphQL, Google Sheets, Salesforce, IMAP mailboxes."""

from __future__ import annotations

import email
import email.policy
import imaplib
import json
from typing import Any

from .base import Connector, ConnectorError, bool_setting, chunks, field, json_value, require, timed, to_jsonable

CAT = "APIs & SaaS"
AUTH = "Authentication"
PAGING = "Paging"


def dig(obj: Any, path: str | None):
    """'data.items' -> obj['data']['items'];  '' -> obj."""
    if not path:
        return obj
    for p in str(path).split("."):
        if obj is None:
            return None
        obj = obj[int(p)] if isinstance(obj, list) and p.isdigit() else obj.get(p) if isinstance(obj, dict) else None
    return obj


def _auth_fields() -> list[dict]:
    return [field("auth", "Authentication", "select", section=AUTH, default="none",
                  options=[{"value": "none", "label": "None"}, {"value": "bearer", "label": "Bearer token"},
                           {"value": "basic", "label": "User name and password"}, {"value": "header", "label": "API key in a header"},
                           {"value": "query", "label": "API key in the query string"}, {"value": "oauth2", "label": "OAuth2 client credentials"}]),
            field("token", "Token", "password", section=AUTH, secret=True, show_if={"auth": "bearer"}),
            field("username", "User name", section=AUTH, show_if={"auth": "basic"}),
            field("password", "Password", "password", section=AUTH, secret=True, show_if={"auth": "basic"}),
            field("key_name", "Header / parameter name", section=AUTH, default="X-API-Key", show_if={"auth": ["header", "query"]}),
            field("api_key", "API key", "password", section=AUTH, secret=True, show_if={"auth": ["header", "query"]}),
            field("token_url", "Token URL", section=AUTH, show_if={"auth": "oauth2"}),
            field("client_id", "Client ID", section=AUTH, show_if={"auth": "oauth2"}),
            field("client_secret", "Client secret", "password", section=AUTH, secret=True, show_if={"auth": "oauth2"}),
            field("scope", "Scope", section=AUTH, show_if={"auth": "oauth2"}),
            field("headers", "Extra headers (JSON)", "textarea", section=AUTH, placeholder='{"Accept": "application/json"}'),
            field("verify_tls", "Verify TLS certificate", "boolean", section=AUTH, default=True)]


class _ApiBase(Connector):
    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    def url_mode(self):
        return False

    @property
    def http(self):
        if self._c is None:
            httpx = require("httpx")
            headers = {"Accept": "application/json", **(json.loads(self.s["headers"]) if self.s.get("headers") else {})}
            params: dict = {}
            auth = None
            mode = self.s.get("auth") or "none"
            if mode == "bearer":
                headers["Authorization"] = f"Bearer {self.s.get('token')}"
            elif mode == "basic":
                auth = (self.s.get("username") or "", self.s.get("password") or "")
            elif mode == "header":
                headers[self.s.get("key_name") or "X-API-Key"] = self.s.get("api_key") or ""
            elif mode == "query":
                params[self.s.get("key_name") or "api_key"] = self.s.get("api_key") or ""
            elif mode == "oauth2":
                r = httpx.post(self.s["token_url"], data={"grant_type": "client_credentials", "client_id": self.s.get("client_id"),
                                                           "client_secret": self.s.get("client_secret"), **({"scope": self.s["scope"]} if self.s.get("scope") else {})},
                               timeout=30)
                r.raise_for_status()
                headers["Authorization"] = f"Bearer {r.json()['access_token']}"
            self._c = httpx.Client(base_url=str(self.s.get("base_url") or "").rstrip("/"), headers=headers, params=params, auth=auth,
                                   verify=bool_setting(self.s.get("verify_tls"), True), timeout=float(self.s.get("timeout") or 60),
                                   follow_redirects=True)
        return self._c

    def close(self):
        if self._c is not None:
            self._c.close()
            self._c = None

    def _req(self, method, path, **kw):
        for attempt in range(4):
            r = self.http.request(method, path, **kw)
            if r.status_code in (429, 502, 503, 504) and attempt < 3:
                import time

                time.sleep(float(r.headers.get("Retry-After") or 2 ** attempt))
                continue
            if r.status_code >= 400:
                raise ConnectorError(f"{method} {path}: HTTP {r.status_code}: {r.text[:300]}")
            return r
        raise ConnectorError("unreachable")


# ====================================================================== REST

class RestApi(_ApiBase):
    kind, label, category = "http", "REST / JSON API", CAT
    description = "Any HTTP JSON API with paging."
    capabilities = {"stream", "write", "incremental"}
    requires = ["httpx"]
    target_label = "Endpoint path, e.g. /v1/orders"
    query_label = "Query parameters (JSON), e.g. {\"status\": \"paid\"}"
    fields = [field("base_url", "Base URL", required=True, placeholder="https://api.example.com"), *_auth_fields(),
              field("records_path", "Rows are at (path in the response)", section=PAGING, placeholder="data.items (empty: the response itself)"),
              field("paging", "Paging", "select", section=PAGING, default="none",
                    options=[{"value": "none", "label": "No paging"}, {"value": "page", "label": "Page number"},
                             {"value": "offset", "label": "Offset and limit"}, {"value": "cursor", "label": "Cursor / next token"},
                             {"value": "link", "label": "Link header / next URL"}]),
              field("page_param", "Page / offset parameter", section=PAGING, default="page", show_if={"paging": ["page", "offset"]}),
              field("size_param", "Page size parameter", section=PAGING, default="per_page", show_if={"paging": ["page", "offset", "cursor"]}),
              field("first_page", "First page number", "number", section=PAGING, default=1, show_if={"paging": "page"}),
              field("cursor_param", "Cursor parameter", section=PAGING, default="cursor", show_if={"paging": "cursor"}),
              field("cursor_path", "Next cursor is at", section=PAGING, placeholder="meta.next_cursor", show_if={"paging": "cursor"}),
              field("next_path", "Next URL is at (empty: Link header)", section=PAGING, show_if={"paging": "link"}),
              field("since_param", "Watermark parameter", section=PAGING, help="Query parameter given the last watermark value, e.g. updated_since"),
              field("timeout", "Timeout (seconds)", "number", section=PAGING, default=60)]

    def test(self):
        return timed(lambda: {"status": self.http.get("/").status_code})

    def pages(self, spec):
        path = spec.get("target") or "/"
        params = dict(json_value(spec.get("query")) or {}) if spec.get("query") else {}
        if spec.get("since") is not None and self.s.get("since_param"):
            params[self.s["since_param"]] = spec["since"]
        size = max(1, int(spec.get("page_size") or 100))
        mode = self.s.get("paging") or "none"
        max_pages = int(spec.get("max_pages") or 0)
        page_no = int(self.s.get("first_page") or 1)
        offset = 0
        cursor = None
        url: str | None = path
        n = 0
        while url:
            p = dict(params)
            if mode == "page":
                p.update({self.s.get("page_param") or "page": page_no, self.s.get("size_param") or "per_page": size})
            elif mode == "offset":
                p.update({self.s.get("page_param") or "offset": offset, self.s.get("size_param") or "limit": size})
            elif mode == "cursor":
                p[self.s.get("size_param") or "limit"] = size
                if cursor:
                    p[self.s.get("cursor_param") or "cursor"] = cursor
            r = self._req("GET", url, params=p if mode != "link" or n == 0 else None)
            body = r.json()
            rows = dig(body, self.s.get("records_path"))
            rows = rows if isinstance(rows, list) else ([rows] if rows else [])
            rows = [x if isinstance(x, dict) else {"value": x} for x in rows]
            if rows:
                yield rows
            n += 1
            if not rows or mode == "none" or (max_pages and n >= max_pages):
                return
            if mode == "page":
                page_no += 1
            elif mode == "offset":
                offset += len(rows)
            elif mode == "cursor":
                cursor = dig(body, self.s.get("cursor_path"))
                if not cursor:
                    return
            elif mode == "link":
                url = dig(body, self.s["next_path"]) if self.s.get("next_path") else r.links.get("next", {}).get("url")

    def write(self, spec, rows):
        mode = spec.get("mode") or "batch"
        if mode == "each":
            for r in rows:
                self._req("POST", spec["target"], json=r)
        else:
            for page in chunks(rows, int(spec.get("batch_size") or 100)):
                self._req("POST", spec["target"], json=page)
        return len(rows)


class GraphQL(_ApiBase):
    kind, label, category = "graphql", "GraphQL API", CAT
    description = "GraphQL endpoints (Relay paging)."
    capabilities = {"stream", "write", "incremental"}
    requires = ["httpx"]
    target_label = "Path to the rows, e.g. data.orders.nodes"
    query_label = "GraphQL query using $first and $after"
    fields = [field("base_url", "Endpoint URL", required=True, placeholder="https://api.example.com/graphql"), *_auth_fields(),
              field("page_info_path", "pageInfo is at", section=PAGING, placeholder="data.orders.pageInfo")]

    def test(self):
        return timed(lambda: {"status": self._req("POST", "", json={"query": "{ __typename }"}).status_code})

    def pages(self, spec):
        q = spec.get("query")
        if not q:
            raise ConnectorError("write the GraphQL query")
        after, n = None, 0
        size = max(1, int(spec.get("page_size") or 100))
        while True:
            vars_ = {"first": size, **({"after": after} if after else {}), **({"since": spec["since"]} if spec.get("since") is not None else {})}
            body = self._req("POST", "", json={"query": q, "variables": vars_}).json()
            if body.get("errors"):
                raise ConnectorError(json.dumps(body["errors"])[:400])
            rows = dig(body, spec.get("target")) or []
            rows = [x.get("node", x) if isinstance(x, dict) else {"value": x} for x in rows]
            if rows:
                yield rows
            n += 1
            info = dig(body, self.s.get("page_info_path")) or {}
            if not rows or not info.get("hasNextPage") or (spec.get("max_pages") and n >= int(spec["max_pages"])):
                return
            after = info.get("endCursor")

    def write(self, spec, rows):
        if not spec.get("query"):
            raise ConnectorError("write the GraphQL mutation (variables: $rows)")
        for page in chunks(rows, int(spec.get("batch_size") or 100)):
            body = self._req("POST", "", json={"query": spec["query"], "variables": {"rows": page}}).json()
            if body.get("errors"):
                raise ConnectorError(json.dumps(body["errors"])[:400])
        return len(rows)


# ====================================================================== Google Sheets

class GoogleSheets(Connector):
    kind, label, category = "google_sheets", "Google Sheets", CAT
    description = "Google Sheets spreadsheets."
    capabilities = {"records", "write", "browse"}
    requires = ["gspread"]
    target_label = "Worksheet name"
    fields = [field("spreadsheet", "Spreadsheet URL or key", required=True),
              field("credentials_json", "Service account key (JSON)", "file", section=AUTH, secret=True, required=True, accept=".json",
                    help="Share the spreadsheet with the service account's e-mail address")]

    def book(self):
        gspread = require("gspread")
        gc = gspread.service_account_from_dict(json.loads(self.s["credentials_json"]))
        s = str(self.s.get("spreadsheet"))
        return gc.open_by_url(s) if s.startswith("http") else gc.open_by_key(s)

    def test(self):
        return timed(lambda: {"title": self.book().title})

    def browse(self, path=None):
        return [{"name": w.title, "kind": "worksheet", "path": w.title, "target": w.title, "detail": f"{w.row_count} rows"} for w in self.book().worksheets()]

    def partitions(self, spec):
        return [{"ws": spec.get("target") or None}]

    def read(self, part):
        b = self.book()
        ws = b.worksheet(part["ws"]) if part.get("ws") else b.sheet1
        rows = ws.get_all_records()
        return rows[: int(part["limit"])] if part.get("limit") else rows

    def write(self, spec, rows):
        b = self.book()
        ws = b.worksheet(spec["target"]) if spec.get("target") else b.sheet1
        head = ws.row_values(1)
        if not head:
            head = list(dict.fromkeys(k for r in rows for k in r))
            ws.append_row(head)
        ws.append_rows([[json.dumps(r.get(h)) if isinstance(r.get(h), (dict, list)) else r.get(h) for h in head] for r in rows],
                       value_input_option="USER_ENTERED")
        return len(rows)


# ====================================================================== Salesforce

class Salesforce(Connector):
    kind, label, category = "salesforce", "Salesforce", CAT
    description = "Salesforce objects through SOQL."
    capabilities = {"stream", "write", "browse", "incremental"}
    requires = ["simple-salesforce"]
    target_label = "Object, e.g. Account"
    query_label = "SOQL query (empty: all fields of the object)"
    fields = [field("domain", "Login domain", "select", default="login", options=[{"value": "login", "label": "Production"},
                                                                                 {"value": "test", "label": "Sandbox"}]),
              field("username", "User name", section=AUTH, required=True),
              field("password", "Password", "password", section=AUTH, secret=True, required=True),
              field("security_token", "Security token", "password", section=AUTH, secret=True)]

    def sf(self):
        ss = require("simple_salesforce", "simple-salesforce")
        return ss.Salesforce(username=self.s.get("username"), password=self.s.get("password"), security_token=self.s.get("security_token") or "",
                             domain=self.s.get("domain") or "login")

    def test(self):
        return timed(lambda: {"objects": len(self.sf().describe()["sobjects"])})

    def browse(self, path=None):
        sf = self.sf()
        if not path:
            return [{"name": o["name"], "kind": "object", "path": o["name"], "target": o["name"], "detail": o["label"]}
                    for o in sf.describe()["sobjects"] if o.get("queryable")]
        return [{"name": f["name"], "kind": "field", "path": f"{path}/{f['name']}", "detail": f["type"]} for f in getattr(sf, path).describe()["fields"]]

    def pages(self, spec):
        sf = self.sf()
        q = spec.get("query")
        if not q:
            fields = [f["name"] for f in getattr(sf, spec["target"]).describe()["fields"] if f["type"] not in ("address", "location")]
            q = f"SELECT {', '.join(fields)} FROM {spec['target']}"
            if spec.get("watermark_field") and spec.get("since") is not None:
                q += f" WHERE {spec['watermark_field']} > {spec['since']}"
            if spec.get("watermark_field"):
                q += f" ORDER BY {spec['watermark_field']}"
        size = max(1, int(spec.get("page_size") or 2000))
        page = []
        for rec in sf.query_all_iter(q):
            rec = {k: v for k, v in rec.items() if k != "attributes"}
            page.append(rec)
            if len(page) >= size:
                yield to_jsonable(page)
                page = []
        if page:
            yield to_jsonable(page)

    def write(self, spec, rows):
        sf = self.sf()
        obj = getattr(sf.bulk, spec["target"])
        key = (spec.get("key") or [None])[0]
        res = obj.upsert(rows, key, batch_size=10000) if key else obj.insert(rows, batch_size=10000)
        bad = [r for r in res if not r.get("success")]
        if bad:
            raise ConnectorError(f"{len(bad)} rows failed: {bad[0].get('errors')}")
        return len(rows)


# ====================================================================== IMAP

class Imap(Connector):
    stable_partitions = True
    kind, label, category = "imap", "E-mail (IMAP)", CAT
    description = "Mailboxes over IMAP. Read only."
    capabilities = {"records", "incremental", "browse"}
    requires = []
    target_label = "Mailbox folder, e.g. INBOX"
    query_label = "IMAP search criteria, e.g. FROM \"invoices@example.com\""
    fields = [field("host", "IMAP server", required=True), field("port", "Port", "number", default=993),
              field("ssl", "Use TLS", "boolean", default=True),
              field("username", "User name", section=AUTH, required=True), field("password", "Password / app password", "password", section=AUTH, secret=True),
              field("include_body", "Include message text", "boolean", section="Options", default=True),
              field("include_attachments", "Include attachments (base64)", "boolean", section="Options", default=False)]

    def _m(self):
        cls = imaplib.IMAP4_SSL if bool_setting(self.s.get("ssl"), True) else imaplib.IMAP4
        m = cls(self.s.get("host"), int(self.s.get("port") or (993 if bool_setting(self.s.get("ssl"), True) else 143)))
        m.login(self.s.get("username"), self.s.get("password") or "")
        return m

    def test(self):
        def go():
            m = self._m()
            m.logout()
            return {}
        return timed(go)

    def browse(self, path=None):
        m = self._m()
        try:
            _, boxes = m.list()
            out = []
            for b in boxes or []:
                name = b.decode().split(' "/" ')[-1].split(' "." ')[-1].strip('"')
                out.append({"name": name, "kind": "mailbox", "path": name, "target": name})
            return out
        finally:
            m.logout()

    def partitions(self, spec):
        box = spec.get("target") or "INBOX"
        m = self._m()
        try:
            m.select(f'"{box}"', readonly=True)
            crit = spec.get("query") or "ALL"
            if spec.get("since") is not None:
                crit = f"UID {int(spec['since']) + 1}:* {crit}"
            _, data = m.uid("search", None, crit)
            uids = [int(u) for u in (data[0] or b"").split() if spec.get("since") is None or int(u) > int(spec["since"])]
        finally:
            m.logout()
        size = max(1, int(spec.get("page_size") or 50))
        return [{"box": box, "uids": page, "wm": max(page)} for page in chunks(sorted(uids), size)]

    def read(self, part):
        import base64

        m = self._m()
        rows = []
        try:
            m.select(f'"{part["box"]}"', readonly=True)
            uids = part["uids"][: int(part["limit"])] if part.get("limit") else part["uids"]
            for uid in uids:
                _, data = m.uid("fetch", str(uid), "(RFC822)")
                if not data or not isinstance(data[0], tuple):
                    continue
                msg = email.message_from_bytes(data[0][1], policy=email.policy.default)
                row: dict[str, Any] = {"uid": uid, "message_id": msg.get("Message-ID"), "from": msg.get("From"), "to": msg.get("To"),
                                       "cc": msg.get("Cc"), "subject": msg.get("Subject"), "date": msg.get("Date")}
                if bool_setting(self.s.get("include_body"), True):
                    body = msg.get_body(preferencelist=("plain", "html"))
                    row["text"] = body.get_content() if body else ""
                atts = []
                for a in msg.iter_attachments():
                    item = {"filename": a.get_filename(), "content_type": a.get_content_type()}
                    if bool_setting(self.s.get("include_attachments")):
                        item["base64"] = base64.b64encode(a.get_payload(decode=True) or b"").decode()
                    atts.append(item)
                row["attachments"] = atts
                rows.append(row)
        finally:
            m.logout()
        return rows


CONNECTORS = [RestApi, GraphQL, GoogleSheets, Salesforce, Imap]
