"""Content search: the rows and text inside a dataset, in its own search index (plans/metadata-and-search.md,
sections 3 to 5).

The control plane decides what to index and when (server/src/services/contentIndex.js): it creates the index, starts
the hidden system flow that fills it, and switches the dataset's alias to a fully filled index. This module is what
that flow runs on the Ray workers, plus two small calls of the API's helper:

    list_parts(p, ctx)      the flow's first step (a source): the dataset's parts - table pages, files, the items of an
                            exported dataset's latest version
    index_item(item, p, ctx)  the second step, once per part: read it, turn it into search documents, send them
    estimate(req)           python -m idfp.helper content-estimate: rows or files, columns, index size, time
    check(req)              python -m idfp.helper content-check: a cheap fingerprint of each dataset (row count and
                            newest "updated at" value of a table; names, sizes and tags of files) for the hourly check

One hit (one search document):
    a row        of a table, CSV, JSON Lines, Parquet or JSON file: kind "row", its columns under `c.<column>`;
    a passage    about 1,000 characters (a little overlap) of a long text in a row (kind "passage", linked to its
                 row and column), or of a plain text file or a PDF with real text (with the file and the page).
Scanned PDFs (no text layer), office files, images, audio and video are counted as skipped.

Languages, two layers: every text is analysed with ICU (any language, also those written without spaces); the
language of each row or passage is detected here, offline (py3langid, its model ships inside the package), and where
Elasticsearch has rules for that language the text also goes to `stem_<language>`, so "invoice" finds "invoices".
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from typing import Any, Iterable, Iterator

# ISO 639-1 code (as the detector names it) -> Elasticsearch's built-in language analyzer. The server's index mapping
# has one `stem_<code>` field per entry (services/contentIndex.js, LANGS: keep both lists the same).
LANG_ANALYZERS = {
    "ar": "arabic", "hy": "armenian", "eu": "basque", "bn": "bengali", "bg": "bulgarian", "ca": "catalan", "cs": "czech",
    "da": "danish", "nl": "dutch", "en": "english", "et": "estonian", "fi": "finnish", "fr": "french", "gl": "galician",
    "de": "german", "el": "greek", "hi": "hindi", "hu": "hungarian", "id": "indonesian", "ga": "irish", "it": "italian",
    "lv": "latvian", "lt": "lithuanian", "no": "norwegian", "nb": "norwegian", "nn": "norwegian", "fa": "persian",
    "pt": "portuguese", "ro": "romanian", "ru": "russian", "sr": "serbian", "es": "spanish", "sv": "swedish",
    "tr": "turkish", "th": "thai",
}
# the detector's codes that share another code's field
LANG_FIELD = {"nb": "no", "nn": "no"}

TABLE_EXTS = {".csv", ".tsv", ".jsonl", ".ndjson", ".json", ".parquet"}
TEXT_EXTS = {".txt", ".text", ".md", ".markdown", ".rst", ".log", ".html", ".htm", ".xml"}
PDF_EXTS = {".pdf"}
# columns named like passwords or keys are left out by default, like columns tagged as personal data
SECRET_NAME = re.compile(r"(password|passwd|secret|token|api_?key|private_?key|credential)", re.I)
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$")
NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
BULK_DOCS = 500
BULK_BYTES = 5 << 20
DEFAULTS = {"passage_chars": 1000, "overlap": 100, "long_chars": 1500, "page_size": 2000}


class IndexFull(Exception):
    """The dataset's index reached the size limit an admin set (Admin → Settings → Search)."""


class SearchNodeError(Exception):
    pass


# ---------------------------------------------------------------- names, text, languages

def field_name(name: Any) -> str:
    """A column's field under `c.`: dots would make an object path, so they (and a few characters queries treat
    specially) become underscores. The server does the same (contentIndex.js fieldOf)."""
    out = re.sub(r"[.\s*?\"\\,#]", "_", str(name)).strip()
    return out[:200] or "_"


_IDENT = None


def _identifier():
    global _IDENT
    if _IDENT is None:
        try:
            from py3langid import langid

            if hasattr(langid.LanguageIdentifier, "from_pickled_model"):  # 0.2 (the Ray image: Ray's numpy 1)
                _IDENT = langid.LanguageIdentifier.from_pickled_model(langid.MODEL_FILE, norm_probs=True)
            else:  # 0.3 and later (numpy 2): the model file is named inside the package
                path = os.path.join(os.path.dirname(langid.__file__), langid.MODEL_FILE)
                _IDENT = langid.LanguageIdentifier.from_modelpath(path, norm_probs=True)
        except Exception:  # noqa: BLE001 - not installed: every text keeps the universal layer only
            _IDENT = False
    return _IDENT


def detect_language(text: str, min_chars: int = 30, min_prob: float = 0.7) -> str | None:
    """The language of a text (ISO 639-1), or None when it is too short or the detector is not sure."""
    text = (text or "").strip()
    if len(text) < min_chars:
        return None
    ident = _identifier()
    if not ident:
        return None
    lang, prob = ident.classify(text[:2000])
    return lang if prob >= min_prob else None


def stem_field(lang: str | None) -> str | None:
    """The `stem_<code>` field for a language, or None when Elasticsearch has no rules for it (Chinese, Japanese, ...:
    the universal layer alone)."""
    if not lang or lang not in LANG_ANALYZERS:
        return None
    return f"stem_{LANG_FIELD.get(lang, lang)}"


def passages(text: str, size: int = 1000, overlap: int = 100) -> list[str]:
    """Split a long text into passages of about `size` characters, overlapping a little, cut at a sentence end or a
    space when one is near (never inside a word, where it can be helped)."""
    text = text or ""
    if len(text) <= size:
        return [text] if text.strip() else []
    out = []
    start = 0
    n = len(text)
    while start < n:
        end = min(n, start + size)
        if end < n:
            window = text[start + size // 2:end]
            cut = max(window.rfind(". "), window.rfind("。"), window.rfind("\n"), window.rfind("! "), window.rfind("? "))
            if cut >= 0:
                end = start + size // 2 + cut + 1
            else:
                sp = window.rfind(" ")
                if sp >= 0:
                    end = start + size // 2 + sp
        piece = text[start:end].strip()
        if piece:
            out.append(piece)
        if end >= n:
            break
        start = max(end - overlap, start + 1)
        # start the next passage at a word boundary inside the overlap
        if 0 < start < n and not text[start - 1].isspace():
            sp = text.find(" ", start, end)
            if sp >= 0:
                start = sp + 1
    return out


def flatten(row: dict, depth: int = 3, prefix: str = "") -> dict:
    """Nested objects become dotted names (a.b.c), to `depth` levels; lists of plain values stay lists, other lists
    and deeper objects become JSON text."""
    out: dict = {}
    for k, v in row.items():
        name = f"{prefix}{k}"
        if isinstance(v, dict) and depth > 1 and not set(v) <= {"$oid", "$date", "$numberLong"}:
            out.update(flatten(v, depth - 1, f"{name}."))
        elif isinstance(v, dict):
            out[name] = v.get("$oid") or v.get("$date") or v.get("$numberLong") or json.dumps(v, ensure_ascii=False, default=str)
        elif isinstance(v, (list, tuple)):
            if all(isinstance(x, (str, int, float, bool)) or x is None for x in v):
                out[name] = [x for x in v if x is not None]
            else:
                out[name] = json.dumps(v, ensure_ascii=False, default=str)
        else:
            out[name] = v
    return out


def type_of_values(values: list) -> str:
    """text | integer | number | date | boolean, from a sample of one column's values (CSV numbers are text)."""
    vals = [v for v in values if v is not None and v != "" and v != []]
    if not vals:
        return "text"
    if all(isinstance(v, bool) for v in vals):
        return "boolean"
    if all(isinstance(v, int) and not isinstance(v, bool) for v in vals):
        return "integer"
    if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in vals):
        return "number"
    if all(isinstance(v, (dt.date, dt.datetime)) for v in vals):
        return "date"
    if all(isinstance(v, str) for v in vals):
        if all(NUMBER.match(v.strip()) for v in vals):
            return "integer" if all(re.match(r"^[+-]?\d+$", v.strip()) for v in vals) else "number"
        if all(ISO_DATE.match(v.strip()) for v in vals):
            return "date"
    return "text"


def _coerce(value: Any, kind: str) -> Any:
    """A value as its column's type in the index; None when it does not fit (the row keeps its other columns)."""
    if value is None:
        return None
    if kind in ("number", "integer"):
        if isinstance(value, bool):
            return int(value)
        if isinstance(value, (int, float)):
            return value
        if isinstance(value, str) and NUMBER.match(value.strip()):
            x = float(value)
            return int(x) if kind == "integer" and x.is_integer() else x
        return None
    if kind == "date":
        if isinstance(value, (dt.date, dt.datetime)):
            return value.isoformat()
        if isinstance(value, str) and ISO_DATE.match(value.strip()):
            return value.strip().replace(" ", "T", 1)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return int(value)  # epoch milliseconds
        return None
    if kind == "boolean":
        if isinstance(value, bool):
            return value
        if isinstance(value, str) and value.strip().lower() in ("true", "false", "1", "0", "yes", "no"):
            return value.strip().lower() in ("true", "1", "yes")
        return None
    if isinstance(value, list):
        return [str(x) for x in value]
    if isinstance(value, (dt.date, dt.datetime)):
        return value.isoformat()
    return str(value)


def _doc_id(*parts: Any) -> str:
    s = "|".join(str(p) for p in parts)
    return s if len(s.encode()) <= 400 else hashlib.sha1(s.encode()).hexdigest()


# ---------------------------------------------------------------- the search node

class Node:
    """Plain HTTP to Elasticsearch (no client library: the workers need nothing more)."""

    def __init__(self, url: str, timeout: float = 120.0, headers: dict | None = None, verify_tls: bool = True):
        if not url:
            raise SearchNodeError("no search node is set up")
        self.url = url.rstrip("/")
        self.timeout = timeout
        self.headers = dict(headers or {})  # the sign-in (Authorization): never logged
        self.ssl = None
        if not verify_tls and self.url.startswith("https:"):
            self.ssl = ssl.create_default_context()
            self.ssl.check_hostname = False
            self.ssl.verify_mode = ssl.CERT_NONE

    @classmethod
    def of(cls, ctx, job: dict) -> "Node":
        """The node of the run's context (address and sign-in from Admin → Settings → Search); a job's url (tests)."""
        conf = getattr(ctx, "_search_node", None) or {}
        return cls(conf.get("url") or job.get("url") or "", headers=conf.get("headers"), verify_tls=conf.get("verify_tls", True))

    def call(self, method: str, path: str, body: Any = None, ndjson: bool = False, ok: tuple = ()) -> Any:
        data = None
        headers = dict(self.headers)
        if body is not None:
            data = body.encode("utf-8") if ndjson else json.dumps(body, default=str).encode("utf-8")
            headers["content-type"] = "application/x-ndjson" if ndjson else "application/json"
        req = urllib.request.Request(f"{self.url}{path}", data=data, method=method, headers=headers)
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=self.timeout, context=self.ssl) as res:
                    text = res.read().decode("utf-8")
                    return json.loads(text) if text else None
            except urllib.error.HTTPError as exc:
                text = exc.read().decode("utf-8", errors="replace")
                if exc.code in ok:
                    return json.loads(text) if text.startswith("{") else None
                if exc.code in (429, 502, 503, 504) and attempt < 3:  # busy: wait and send again
                    time.sleep(2 * (attempt + 1))
                    continue
                raise SearchNodeError(f"the search node answered {exc.code}: {text[:300]}") from None
            except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
                if attempt < 3:
                    time.sleep(2 * (attempt + 1))
                    continue
                raise SearchNodeError(f"the search node is not reachable: {exc}") from None
        raise SearchNodeError("the search node did not answer")

    def store_bytes(self, index: str) -> int:
        r = self.call("GET", f"/{index}/_stats/store", ok=(404,)) or {}
        return int(((r.get("_all") or {}).get("primaries") or {}).get("store", {}).get("size_in_bytes") or 0)


class Sender:
    """Collects documents and sends them in bulk; stops with IndexFull before the index passes max_bytes."""

    def __init__(self, node: Node, index: str, max_bytes: int = 0):
        self.node, self.index, self.max_bytes = node, index, int(max_bytes or 0)
        self.lines: list[str] = []
        self.pending = 0
        self.size = 0
        self.sent = 0
        self.failed = 0
        self.first_error = ""
        self.since_check = 0
        self.known = None  # the index's size at the last check

    def add(self, doc_id: str, doc: dict) -> None:
        line = json.dumps(doc, ensure_ascii=False, default=str)
        self.lines.append(json.dumps({"index": {"_id": doc_id}}))
        self.lines.append(line)
        self.pending += 1
        self.size += len(line)
        if self.pending >= BULK_DOCS or self.size >= BULK_BYTES:
            self.flush()

    def _guard(self) -> None:
        if not self.max_bytes:
            return
        if self.known is None or self.since_check >= 4 * BULK_BYTES:
            self.known = self.node.store_bytes(self.index)
            self.since_check = 0
        # what is sent but not yet measured counts too (the node compresses: roughly what was sent)
        if self.known + self.since_check + self.size > self.max_bytes:
            mb = self.max_bytes / 1048576
            raise IndexFull(f"the search index of this dataset reached its size limit ({mb:.0f} MB, Admin → Settings → Search): "
                            "indexing stopped. Pick fewer columns, or ask an admin for a higher limit")

    def flush(self) -> None:
        if not self.lines:
            return
        self._guard()
        body = "\n".join(self.lines) + "\n"
        r = self.node.call("POST", f"/{self.index}/_bulk", body, ndjson=True) or {}
        if r.get("errors"):
            for it in r.get("items") or []:
                x = it.get("index") or {}
                if x.get("error"):
                    self.failed += 1
                    if not self.first_error:
                        err = x["error"]
                        self.first_error = f"{err.get('type')}: {err.get('reason')}"[:300]
        self.sent += self.pending
        self.since_check += self.size
        self.lines, self.pending, self.size = [], 0, 0

    def delete_passages(self, rows: list[str]) -> None:
        """Changed rows: their old passages go first (a shorter text has fewer)."""
        for i in range(0, len(rows), 1000):
            self.node.call("POST", f"/{self.index}/_delete_by_query?conflicts=proceed",
                           {"query": {"bool": {"filter": [{"term": {"kind": "passage"}}, {"terms": {"row": rows[i:i + 1000]}}]}}})


# ---------------------------------------------------------------- documents

class Builder:
    """Turns rows and texts into search documents, as the job's settings say:
    include (None: every column not left out), exclude, types {column: text|integer|number|date|boolean},
    language (auto or a code), key (the row id column), passage_chars, overlap, long_chars."""

    def __init__(self, job: dict):
        self.include = set(job["include"]) if job.get("include") is not None else None
        self.exclude = set(job.get("exclude") or [])
        self.types = dict(job.get("types") or {})
        self.language = job.get("language") or "auto"
        self.key = job.get("key") or None
        self.size = int(job.get("passage_chars") or DEFAULTS["passage_chars"])
        self.overlap = int(job.get("overlap") or DEFAULTS["overlap"])
        self.long = int(job.get("long_chars") or DEFAULTS["long_chars"])
        self.langs: dict[str, int] = {}
        self.now = dt.datetime.now(dt.timezone.utc).isoformat()

    def wanted(self, name: str) -> bool:
        if name in self.exclude:
            return False
        if self.include is not None:
            return name in self.include
        return not SECRET_NAME.search(name)

    def lang_of(self, text: str, fallback: str | None) -> str | None:
        if self.language != "auto":
            return self.language
        return detect_language(text) or fallback

    def _count(self, lang: str | None) -> None:
        k = lang or "-"
        self.langs[k] = self.langs.get(k, 0) + 1

    def _with_stem(self, doc: dict, lang: str | None, text: str) -> dict:
        f = stem_field(lang)
        if f and text:
            doc[f] = text
        doc["lang"] = lang
        self._count(lang)
        return doc

    def rows(self, rows: Iterable[dict], where: dict, fallback_lang: str | None = None) -> Iterator[tuple[str, dict, str]]:
        """→ (id, document, row id) for each row and each passage of its long texts. where: {item, file, uri}."""
        n = 0
        for raw in rows:
            if not isinstance(raw, dict):
                raw = {"value": raw}
            row = flatten(raw)
            n += 1
            rid = None
            if self.key and row.get(self.key) not in (None, "", []):
                rid = str(row[self.key])
            rid = rid or f"{where.get('item')}#{n}"
            c, long, texts, long_texts = {}, {}, [], []
            for name, value in row.items():
                if not self.wanted(name) or value in (None, "", []):
                    continue
                kind = self.types.get(name)
                if kind is None:
                    kind = type_of_values([value] if not isinstance(value, list) else value)
                    if kind == "date" and isinstance(value, str):
                        kind = "text"  # a column of unknown type: dates stay text (a new column must not fail the row)
                v = _coerce(value, kind)
                if v is None:
                    continue
                if kind == "text":
                    s = " ".join(v) if isinstance(v, list) else v
                    if len(s) > self.long:
                        long[field_name(name)] = s[:300]
                        long_texts.append((name, s))
                        continue
                    texts.append(s)
                c[field_name(name)] = v
            joined = " · ".join(texts)
            lang = self.lang_of(" ".join([joined, *(t[:1000] for _, t in long_texts)]), fallback_lang)
            doc = {"kind": "row", "row": rid, "item": where.get("item"), "c": c, "at": self.now}
            if where.get("file"):
                doc.update(file=where["file"], uri=where.get("uri"))
            if long:
                doc["long"] = long
            yield _doc_id("r", rid), self._with_stem(doc, lang, joined), rid
            for name, text in long_texts:
                for i, part in enumerate(passages(text, self.size, self.overlap)):
                    p = {"kind": "passage", "row": rid, "col": field_name(name), "part": i + 1, "item": where.get("item"), "text": part, "at": self.now}
                    if where.get("file"):
                        p.update(file=where["file"], uri=where.get("uri"))
                    yield _doc_id("p", rid, field_name(name), i + 1), self._with_stem(p, self.lang_of(part, lang), part), rid

    def text(self, text: str, where: dict, page: int | None = None, fallback_lang: str | None = None) -> Iterator[tuple[str, dict]]:
        """The passages of a file's text (one page of a PDF, or a whole text file)."""
        for i, part in enumerate(passages(text, self.size, self.overlap)):
            p = {"kind": "passage", "row": None, "item": where.get("item"), "file": where.get("file"), "uri": where.get("uri"),
                 "page": page, "part": i + 1, "text": part, "at": self.now}
            yield _doc_id("f", where.get("item"), page or 0, i + 1), self._with_stem(p, self.lang_of(part, fallback_lang), part)


def _ext(uri: str, key: str = "") -> str:
    from .storage import uri_ext

    e = uri_ext(uri) if uri else ""
    return e or os.path.splitext(key or "")[1].lower()


def _html_text(s: str) -> str:
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", s)
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    return re.sub(r"[ \t]+", " ", s.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">"))


def _pdf_pages(data: bytes) -> list[str]:
    import io

    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    return [(page.extract_text() or "") for page in reader.pages]


def _rows_of(uri: str, ctx) -> Iterator[dict]:
    from .profile import _rows_of as rows_of

    yield from rows_of(uri, ctx)


def _is_table(uri: str) -> bool:
    from .profile import is_table

    return is_table(uri)


def index_item(item, p: dict, ctx) -> dict:
    """The second step: one part of the dataset (a page of a table, a file, an item of an exported dataset) into the
    index. Errors reading one file are counted, not raised (one damaged file must not stop the others); errors of the
    search node, and the size limit, stop the step."""
    job = p.get("job") or {}
    node = Node.of(ctx, job)
    sender = Sender(node, job["index"], job.get("max_bytes") or 0)
    b = Builder(job)
    uri = item.uri or ""
    key = item.key
    stats = {"docs": 0, "rows": 0, "passages": 0, "pages": 0, "files": 0, "skipped": 0}
    where = {"item": key}
    if job.get("kind") in ("folder", "files", "asset"):
        where.update(file=key, uri=uri)
        stats["files"] = 1
    ext = _ext(uri, key)
    try:
        if _is_table(uri):
            batch: list[dict] = []

            def send(batch_rows: list[dict]) -> None:
                # rows too short to tell their language take the language of their neighbours
                sample = " ".join(str(v) for r in batch_rows[:30] for v in (r.values() if isinstance(r, dict) else [r]) if isinstance(v, str))[:5000]
                fallback = b.lang_of(sample, None) if b.language == "auto" else b.language
                docs = list(b.rows(batch_rows, where, fallback))
                if job.get("mode") == "changes":  # changed rows: their old passages go first (a shorter text has fewer)
                    sender.flush()
                    sender.delete_passages(sorted({rid for _, d, rid in docs if d["kind"] == "row"}))
                for doc_id, doc, _ in docs:
                    stats["passages" if doc["kind"] == "passage" else "rows"] += 1
                    stats["docs"] += 1
                    sender.add(doc_id, doc)

            for r in _rows_of(uri, ctx):
                batch.append(r)
                if len(batch) >= 500:
                    send(batch)
                    batch = []
            if batch:
                send(batch)
        elif ext in PDF_EXTS or ext in TEXT_EXTS:
            data = ctx.storage.read_bytes(uri)
            if ext in PDF_EXTS:
                pages = _pdf_pages(data)
                with_text = [i for i, t in enumerate(pages) if len(t.strip()) >= 20]
                if not with_text:
                    stats.update(skipped=1, reason="scanned PDF (no text layer)")
                    return stats
                fallback = b.lang_of(" ".join(pages[i] for i in with_text[:3])[:5000], None)
                for i in with_text:
                    stats["pages"] += 1
                    for doc_id, doc in b.text(pages[i], where, page=i + 1, fallback_lang=fallback):
                        stats["passages"] += 1
                        stats["docs"] += 1
                        sender.add(doc_id, doc)
            else:
                text = data.decode("utf-8", errors="replace")
                if ext in (".html", ".htm", ".xml"):
                    text = _html_text(text)
                fallback = b.lang_of(text[:5000], None)
                for doc_id, doc in b.text(text, where, page=None, fallback_lang=fallback):
                    stats["passages"] += 1
                    stats["docs"] += 1
                    sender.add(doc_id, doc)
        else:
            stats.update(skipped=1, reason=f"no content search for {ext or 'files without an extension'}")
            return stats
        sender.flush()
    except (IndexFull, SearchNodeError):
        raise
    except Exception as exc:  # noqa: BLE001 - an unreadable part is counted, the others go on
        sender.flush()
        stats.update(skipped=1, reason=f"{type(exc).__name__}: {exc}"[:200])
    if sender.failed:
        stats["failed_docs"] = sender.failed
        stats["doc_error"] = sender.first_error[:60]
        if sender.failed >= sender.sent:  # nothing went in: the index refuses these documents
            raise SearchNodeError(f"the search node refused every document of {key}: {sender.first_error}")
    top = sorted(b.langs.items(), key=lambda kv: -kv[1])[:6]
    stats["langs"] = ",".join(f"{k}:{v}" for k, v in top)[:64]
    return stats


# ---------------------------------------------------------------- the parts of a dataset

def _newer(a: Any, b: Any) -> bool:
    """Is watermark a after b? Numbers as numbers, other values (ISO times) as text."""
    try:
        return float(a) > float(b)
    except (TypeError, ValueError):
        return str(a) > str(b)


def list_parts(p: dict, ctx) -> Iterator:
    """The first step: one item per part of the dataset. A table: pages of `page_size` rows (only rows changed since
    the last indexing, in mode "changes" with an "updated at" column); a storage folder or a file folder: its files;
    an exported dataset: the items of its latest version."""
    from flowsdk import NewItem

    from . import connectors
    from .storage import make_uri

    job = p.get("job") or {}
    kind = job.get("kind")
    if kind == "table":
        conn = ctx.datasource(job["datasource"])
        if "records" not in conn.capabilities:
            raise ValueError(f"{conn.label} data sources cannot be read as rows: no content search")
        spec: dict = {"target": job["target"], "page_size": int(job.get("page_size") or DEFAULTS["page_size"])}
        until = None
        if job.get("updated") and hasattr(conn, "max_watermark"):
            spec["watermark_field"] = job["updated"]
            until = conn.max_watermark(spec)
            if job.get("mode") == "changes" and job.get("since") is not None:
                if until is None or not _newer(until, job["since"]):
                    return  # nothing changed since the last indexing
                spec["since"] = job["since"]
            if until is not None:
                spec["until"] = until
        for i, part in enumerate(conn.partitions(spec)):
            yield NewItem(key=f"part-{i:06d}", uri=connectors.part_uri(job["datasource"], part), meta={"wm": until, "partition": i})
        return
    if kind == "folder":
        for f in ctx.storage.find(make_uri(job["backend"], job.get("prefix") or "")):
            yield NewItem(key=f["rel"], uri=f["uri"], meta={"size": f["size"]}, fingerprint=f["fingerprint"])
        return
    if kind == "files":
        conn = ctx.datasource(job["datasource"])
        for f in conn.list_files(job.get("path") or ""):
            yield NewItem(key=f.get("rel") or f["path"], uri=connectors.part_uri(job["datasource"], {"path": f["path"]}),
                          meta={"size": f.get("size")}, fingerprint=f.get("fingerprint"))
        return
    if kind == "asset":
        skip = 0
        while True:
            page = ctx.api.asset_items(job["asset"], "latest", skip, 1000)
            items = page.get("items") or []
            for it in items:
                if it.get("output_uri"):
                    yield NewItem(key=it["key"], uri=it["output_uri"], meta={"version": page.get("version")}, fingerprint=it.get("output_sha"))
            skip += len(items)
            if not items or skip >= int(page.get("total") or 0):
                break
        return
    raise ValueError(f"unknown dataset kind {kind!r}")


# ---------------------------------------------------------------- helper calls: estimate and the hourly check

def _source_files(src: dict, storage, datasources: dict) -> list[dict]:
    """[{uri, rel, size, fingerprint}] of a folder, a file folder, or given item uris (an exported dataset)."""
    from . import connectors
    from .storage import make_uri

    kind = src.get("kind")
    if kind == "folder":
        return storage.find(make_uri(src["backend"], src.get("prefix") or ""))
    if kind == "files":
        conn = connectors.connect(datasources[src["datasource"]], storage)
        return [{"uri": connectors.part_uri(src["datasource"], {"path": f["path"]}), "rel": f.get("rel") or f["path"],
                 "size": int(f.get("size") or 0), "fingerprint": f.get("fingerprint")} for f in conn.list_files(src.get("path") or "")]
    if kind == "asset":
        out = []
        for i, u in enumerate(src.get("items") or []):
            size = 0
            if i < 200:
                try:
                    size = int(storage.info(u).get("size") or 0)
                except Exception:  # noqa: BLE001 - a size is only for the estimate
                    size = 0
            out.append({"uri": u, "rel": u.rsplit("/", 1)[-1], "size": size, "fingerprint": u})
        if len(out) > 200:  # sizes of the rest: like the first ones
            avg = sum(f["size"] for f in out[:200]) / 200
            for f in out[200:]:
                f["size"] = int(avg)
        return out
    raise ValueError(f"unknown dataset kind {kind!r}")


def _count_rows(conn, target: str) -> int | None:
    from .connectors.sql import SqlConnector

    if isinstance(conn, SqlConnector):
        sa = __import__("sqlalchemy")
        with conn.engine.connect() as c:
            return int(c.execute(sa.select(sa.func.count()).select_from(sa.text(conn._from({"target": target})))).scalar() or 0)
    if hasattr(conn, "count") and conn.kind == "mongodb":
        return int(conn.count(target))
    if hasattr(conn, "query") and conn.kind == "clickhouse":
        return int(conn.query(f"SELECT count() AS n FROM {conn._q(target)}")[0]["n"])
    return None


def _columns(rows: list[dict], long_chars: int) -> list[dict]:
    flat = [flatten(r) if isinstance(r, dict) else {"value": r} for r in rows]
    names: list[str] = []
    for r in flat:
        for k in r:
            if k not in names:
                names.append(k)
    out = []
    for name in names[:500]:
        vals = [r.get(name) for r in flat if name in r]
        kind = type_of_values([v[0] if isinstance(v, list) and v else v for v in vals])
        lens = [len(str(v)) for v in vals if isinstance(v, str)]
        out.append({"name": name, "type": kind, "long": bool(lens) and max(lens) > long_chars,
                    "avg_chars": round(sum(lens) / len(lens)) if lens else 0, "secret_like": bool(SECRET_NAME.search(name))})
    return out


DOCS_PER_SECOND = 800  # rows a worker CPU indexes in a second (with language detection), roughly
BYTES_PER_SECOND = 1_500_000  # text bytes a worker CPU reads and indexes in a second, roughly
START_SECONDS = 20  # starting the run on Ray


def estimate(req: dict) -> dict:
    """{source: {kind, datasource, target | backend, prefix | path | items}, storage, datasources, sample, cpus}
    → {kind: rows | files, rows, files: {count, bytes, table, text, pdf, other}, columns: [{name, type, long, ...}],
       docs, index_bytes, seconds, sampled}. Never raises: {error}."""
    from . import connectors
    from .storage import Storage

    try:
        storage = Storage(req.get("storage") or {}, datasources=req.get("datasources") or {})
        datasources = req.get("datasources") or {}
        src = req.get("source") or {}
        n_sample = int(req.get("sample") or 200)
        long_chars = int(req.get("long_chars") or DEFAULTS["long_chars"])
        cpus = max(1, int(req.get("cpus") or 1))
        if src.get("kind") == "table":
            conn = connectors.connect(datasources[src["datasource"]], storage)
            if "records" not in conn.capabilities:
                return {"error": f"{conn.label} data sources cannot be read as rows: no content search"}
            rows = connectors.to_jsonable(conn.sample({"target": src["target"]}, limit=n_sample))
            total = _count_rows(conn, src["target"])
            if total is None:
                parts = conn.partitions({"target": src["target"], "page_size": 1000})
                total = len(parts) * 1000 if len(parts) > 1 else len(rows)
            cols = _columns(rows, long_chars)
            row_bytes = (sum(len(json.dumps(r, default=str)) for r in rows) / len(rows)) if rows else 200
            long_share = sum(c["avg_chars"] for c in cols if c["long"])
            extra_docs = (total or 0) * (long_share / 1000) if long_share else 0
            docs = int((total or 0) + extra_docs)
            index_bytes = int((total or 0) * row_bytes * 1.6 + docs * 120)
            return {"kind": "rows", "rows": total, "columns": cols, "sampled": len(rows), "docs": docs, "index_bytes": index_bytes,
                    "seconds": int(START_SECONDS + docs / (DOCS_PER_SECOND * cpus))}
        files = _source_files(src, storage, datasources)
        by = {"table": [0, 0], "text": [0, 0], "pdf": [0, 0], "other": [0, 0]}
        table_files = []
        for f in files:
            e = _ext(f["uri"], f["rel"])
            k = "table" if e in TABLE_EXTS or _is_table(f["uri"]) else "pdf" if e in PDF_EXTS else "text" if e in TEXT_EXTS else "other"
            by[k][0] += 1
            by[k][1] += int(f.get("size") or 0)
            if k == "table":
                table_files.append(f)
        rows: list[dict] = []
        rows_total = 0
        row_bytes = 200.0
        if table_files:
            for f in table_files[:3]:
                try:
                    for r in _rows_of(f["uri"], _Ctx(storage, datasources)):
                        rows.append(r)
                        if len(rows) >= n_sample:
                            break
                except Exception:  # noqa: BLE001 - a sample is best effort
                    continue
                if len(rows) >= n_sample:
                    break
            row_bytes = (sum(len(json.dumps(r, default=str)) for r in rows) / len(rows)) if rows else 200
            rows_total = _rows_in_files(table_files, storage, row_bytes)
        cols = _columns(rows, long_chars)
        long_share = sum(c["avg_chars"] for c in cols if c["long"])
        text_bytes = by["text"][1] + by["pdf"][1] * 0.25  # the text inside a PDF is a part of the file
        docs = int(rows_total * (1 + long_share / 1000) + text_bytes / 900)
        index_bytes = int(rows_total * row_bytes * 1.6 + text_bytes * 1.6 + docs * 120)
        seconds = int(START_SECONDS + (rows_total / DOCS_PER_SECOND + (by["text"][1] + by["pdf"][1]) / BYTES_PER_SECOND) / cpus)
        return {"kind": "files", "rows": rows_total if table_files else None, "columns": cols, "sampled": len(rows),
                "files": {"count": len(files), "bytes": sum(int(f.get("size") or 0) for f in files),
                          **{k: v[0] for k, v in by.items()}}, "docs": docs, "index_bytes": index_bytes, "seconds": seconds}
    except Exception as exc:  # noqa: BLE001 - shown in the dialog
        return {"error": f"{type(exc).__name__}: {exc}"[:500]}


def _rows_in_files(files: list[dict], storage, row_bytes: float) -> int:
    """Rows in table files: Parquet tells (its footer), others by size over the sampled row size."""
    total = 0
    for i, f in enumerate(files):
        if f["uri"].lower().endswith(".parquet") and i < 50:
            try:
                import pyarrow.parquet as pq

                with storage.open(f["uri"], "rb") as fh:
                    total += pq.ParquetFile(fh).metadata.num_rows
                continue
            except Exception:  # noqa: BLE001
                pass
        total += int((f.get("size") or 0) / max(row_bytes, 1))
    return total


class _Ctx:
    def __init__(self, storage, datasources):
        self.storage = storage
        self._datasources = datasources


def fingerprint(src: dict, storage, datasources: dict, updated: str | None = None) -> dict:
    """A cheap fingerprint of what a dataset holds now: {fp, rows?, newest?, files?}. A table: its row count and its
    newest "updated at" value (or its pages, for connectors that cannot count); folders: file names, sizes and tags."""
    from . import connectors

    kind = src.get("kind")
    if kind == "table":
        conn = connectors.connect(datasources[src["datasource"]], storage)
        rows = _count_rows(conn, src["target"])
        newest = None
        if updated and hasattr(conn, "max_watermark"):
            newest = conn.max_watermark({"target": src["target"], "watermark_field": updated})
        if rows is None:
            parts = conn.partitions({"target": src["target"], "page_size": 1000})
            sig = hashlib.sha1(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()[:16]
            return {"fp": f"parts:{len(parts)}:{sig}:{newest}", "rows": None, "newest": newest}
        return {"fp": f"rows:{rows}:{newest}", "rows": rows, "newest": newest}
    files = _source_files(src, storage, datasources)
    sig = hashlib.sha1("\n".join(f"{f['rel']}|{f.get('size')}|{f.get('fingerprint')}" for f in sorted(files, key=lambda f: f["rel"])).encode()).hexdigest()[:24]
    return {"fp": f"files:{len(files)}:{sig}", "files": len(files)}


def check(req: dict) -> dict:
    """{storage, datasources, datasets: [{urn, source, updated}]} → {urn: {fp, rows, newest} | {error}}."""
    from .storage import Storage

    storage = Storage(req.get("storage") or {}, datasources=req.get("datasources") or {})
    out = {}
    for d in req.get("datasets") or []:
        try:
            out[d["urn"]] = fingerprint(d.get("source") or {}, storage, req.get("datasources") or {}, d.get("updated"))
        except Exception as exc:  # noqa: BLE001 - one unreachable source does not stop the others
            out[d["urn"]] = {"error": f"{type(exc).__name__}: {exc}"[:300]}
    return out
