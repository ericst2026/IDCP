"""Content search on the workers (idfp/content.py): passages, rows and their passages, chosen and left-out
columns, file pages, the size limit, the search node's sign-in. No search node needed (a fake one)."""

from __future__ import annotations

import zlib

import pytest

from idfp import content
from idfp.content import Builder, IndexFull, Node, Sender, field_name, flatten, passages

EN = "The invoices for the maintenance contract were sent on time and each invoice lists the hours worked. "
FR = "Les factures du contrat de maintenance ont été envoyées à temps et chaque facture indique les heures. "
ZH = "季度维护合同的发票已按时寄出。每张发票都列出了工时、更换的零件以及签约时约定的折扣。"


def test_passages_cover_the_text_with_a_little_overlap():
    text = (EN * 40).strip()
    parts = passages(text, 1000, 100)
    assert len(parts) > 3
    assert all(len(p) <= 1100 for p in parts)
    assert parts[0][:30] == text[:30]
    # the next passage starts inside the end of the previous one (a phrase cut in two is still found)
    assert parts[1][:20] in parts[0][-200:]
    assert passages("short text", 1000, 100) == ["short text"]


def test_documents_carry_no_language():
    b = Builder({"key": "id"})
    docs = [d for _, d, _ in b.rows([{"id": 1, "title": ZH, "body": FR * 40}], {"item": "p"})]
    assert docs and all("lang" not in d and not any(k.startswith("stem_") for k in d) for d in docs)


def test_field_names_and_flatten():
    assert field_name("a.b c") == "a_b_c"
    assert flatten({"a": {"b": {"c": 1}}, "x": [1, 2]}) == {"a.b.c": 1, "x": [1, 2]}


def test_rows_long_texts_become_passages_linked_to_their_row():
    b = Builder({"key": "id"})
    rows = [{"id": "n-1", "title": "Ticket one", "body": EN * 40, "amount": 12.5, "api_key": "should-not-be-indexed"}]
    docs = list(b.rows(rows, {"item": "part-0"}))
    row = [d for _, d, _ in docs if d["kind"] == "row"]
    parts = [d for _, d, _ in docs if d["kind"] == "passage"]
    assert len(row) == 1 and len(parts) > 2
    assert row[0]["row"] == "n-1" and row[0]["c"]["title"] == "Ticket one" and row[0]["c"]["amount"] == 12.5
    assert "body" not in row[0]["c"] and len(row[0]["long"]["body"]) == 300  # the long text: its passages, a preview on the row
    assert "api_key" not in row[0]["c"]  # named like a secret: left out unless picked
    assert all(p["row"] == "n-1" and p["col"] == "body" for p in parts)
    assert [p["part"] for p in parts] == list(range(1, len(parts) + 1))


def test_picked_and_left_out_columns():
    rows = [{"id": 1, "title": FR, "contact_email": "user1@example.com", "note": "x"}]
    left_out = Builder({"key": "id", "exclude": ["contact_email"]})
    doc = next(d for _, d, _ in left_out.rows(rows, {"item": "p"}))
    assert "contact_email" not in doc["c"]
    picked = Builder({"key": "id", "include": ["title", "contact_email"]})
    doc = next(d for _, d, _ in picked.rows(rows, {"item": "p"}))
    assert set(doc["c"]) == {"title", "contact_email"}  # the owner's pick: personal data too


def test_rows_marked_as_deleted_keep_the_flag_on_the_row_and_its_passages():
    b = Builder({"key": "id", "deleted": "is_deleted"})
    rows = [{"id": 1, "title": "kept", "is_deleted": False}, {"id": 2, "title": "gone", "body": EN * 40, "is_deleted": "true"},
            {"id": 3, "title": "zero", "is_deleted": 0}]
    docs = [d for _, d, _ in b.rows(rows, {"item": "p"})]
    flag = {(d["row"], d["kind"]): d["deleted"] for d in docs}
    assert flag[("1", "row")] is False and flag[("3", "row")] is False
    assert flag[("2", "row")] is True
    assert all(d["deleted"] is True for d in docs if d["row"] == "2")  # its passages too
    assert all("deleted" not in d for _, d, _ in Builder({"key": "id"}).rows(rows, {"item": "p"}))  # no column chosen: no flag


def test_numbers_and_dates_keep_their_types():
    b = Builder({"key": "id", "types": {"amount": "number", "created_at": "date", "priority": "integer"}})
    doc = next(d for _, d, _ in b.rows([{"id": 1, "amount": "12.5", "created_at": "2026-03-04T08:00:00+00:00", "priority": "3"}], {"item": "p"}))
    assert doc["c"]["amount"] == 12.5 and doc["c"]["priority"] == 3
    assert str(doc["c"]["created_at"]).startswith("2026-03-04")


def _pdf(pages: list[list[str]]) -> bytes:
    objs, kids, font = [], [], 3 + 2 * len(pages)
    for i, lines in enumerate(pages):
        page_no, content_no = 3 + 2 * i, 4 + 2 * i
        kids.append(page_no)
        text = ("BT /F1 11 Tf 50 780 Td 14 TL " + " ".join(f"({ln}) '" for ln in lines) + " ET") if lines else "0 0 m 10 10 l S"
        data = zlib.compress(text.encode("latin-1"))
        objs.append((page_no, f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {content_no} 0 R /Resources << /Font << /F1 {font} 0 R >> >> >>".encode()))
        objs.append((content_no, b"<< /Length " + str(len(data)).encode() + b" /Filter /FlateDecode >>\nstream\n" + data + b"\nendstream"))
    objs = [(1, b"<< /Type /Catalog /Pages 2 0 R >>"), (2, f"<< /Type /Pages /Kids [{' '.join(f'{k} 0 R' for k in kids)}] /Count {len(kids)} >>".encode()), *objs,
            (font, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")]
    out, offsets = b"%PDF-1.4\n", {}
    for n, o in sorted(objs):
        offsets[n] = len(out)
        out += f"{n} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{offsets[n]:010d} 00000 n \n".encode() for n in range(1, len(objs) + 1))
    return out + f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


def test_pdf_pages_become_passages_with_their_page():
    pages = content._pdf_pages(_pdf([["Installing the reporting tool."], ["Exporting the monthly ledger is slow without the filter."], []]))
    assert len(pages) == 3 and "ledger" in pages[1] and not pages[2].strip()
    b = Builder({})
    docs = [d for i, text in enumerate(pages, 1) if text.strip() for _, d in b.text(text, {"item": "manual.pdf", "file": "manual.pdf", "uri": "idfp://x/manual.pdf"}, page=i)]
    assert [d["page"] for d in docs] == [1, 2]
    assert all(d["kind"] == "passage" and d["row"] is None and d["file"] == "manual.pdf" for d in docs)


class FakeNode:
    def __init__(self):
        self.bulks, self.size = [], 0

    def call(self, method, path, body=None, ndjson=False, ok=()):
        if path.endswith("/_bulk"):
            self.bulks.append(body)
            self.size += len(body)
            return {"errors": False, "items": []}
        return {}

    def store_bytes(self, index):
        return self.size


def test_sender_sends_in_bulk_and_stops_at_the_size_limit():
    node = FakeNode()
    s = Sender(node, "idx", max_bytes=0)
    for i in range(1200):
        s.add(f"d{i}", {"kind": "row", "text": "x" * 20})
    s.flush()
    assert len(node.bulks) >= 2  # 500 documents at most per request
    assert sum(b.count("\n") for b in node.bulks) == 2400  # every document: an action line and its body
    small = Sender(FakeNode(), "idx", max_bytes=5000)
    with pytest.raises(IndexFull, match="size limit"):
        for i in range(5000):
            small.add(f"d{i}", {"kind": "row", "text": "y" * 200})
        small.flush()


class Ctx:
    _search_node = {"url": "https://search.example.com:9200/", "headers": {"authorization": "ApiKey abc"}, "verify_tls": False}


def test_the_node_comes_from_the_run_context_with_its_sign_in():
    n = Node.of(Ctx(), {"url": "http://ignored:9200"})
    assert n.url == "https://search.example.com:9200"
    assert n.headers == {"authorization": "ApiKey abc"}
    assert n.ssl is not None  # the certificate is not checked (Admin → Settings → Search)
    plain = Node.of(object(), {"url": "http://search:9200"})  # no context (tests, older runs): the job's address
    assert plain.url == "http://search:9200" and plain.headers == {} and plain.ssl is None
    with pytest.raises(content.SearchNodeError):
        Node.of(object(), {})


def test_column_signature_follows_added_and_dropped_columns():
    from idfp.content import _column_sig

    class Conn:
        def __init__(self, rows):
            self.rows = rows

        def sample(self, spec, limit=20):
            return self.rows

    a = _column_sig(Conn([{"id": 1, "word": "x"}, {"id": 2, "word": None}]), "t")
    assert a and a == _column_sig(Conn([{"word": "y", "id": 3}]), "t")  # the order of columns does not matter
    assert a != _column_sig(Conn([{"id": 1, "word": "x", "extra": None}]), "t")  # added
    assert a != _column_sig(Conn([{"id": 1}]), "t")  # dropped
    assert _column_sig(Conn([]), "t") is None  # an empty table: unknown, never a change by itself

    class Broken:
        def sample(self, spec, limit=20):
            raise RuntimeError("down")

    assert _column_sig(Broken(), "t") is None


def test_parquet_and_orc_files_are_read_row_by_row(tmp_path):
    pa = pytest.importorskip("pyarrow")
    import pyarrow.parquet as pq

    from idfp.records import iter_rows, orc_module, read_rows
    from idfp.scan import orc_columns
    from idfp.storage import Storage

    rows = [{"id": i, "note": f"pump {i} overheating", "at": None} for i in range(25)]
    table = pa.Table.from_pylist(rows, schema=pa.schema([("id", pa.int64()), ("note", pa.string()), ("at", pa.timestamp("ms", tz="UTC"))]))
    pq.write_table(table, tmp_path / "a.parquet", row_group_size=10)
    orc_module().write_table(table, tmp_path / "b.orc")

    class Ctx:
        storage = Storage({"x": {"name": "x", "tier": "cold", "kind": "posix", "posix": {"path": str(tmp_path)}}})

    class Item:
        def __init__(self, uri):
            self.uri = uri

    for name in ("a.parquet", "b.orc"):
        got = list(iter_rows(Item(f"idfp://x/{name}"), Ctx(), batch=7))
        assert [r["id"] for r in got] == list(range(25)) and got[3]["note"] == "pump 3 overheating"
        assert content._is_table(f"idfp://x/{name}")
    assert len(read_rows((tmp_path / "b.orc").read_bytes())) == 25          # found by its first bytes, without a name
    with open(tmp_path / "b.orc", "rb") as fh:
        cols, n = orc_columns(fh, 50)
    assert [c["name"] for c in cols] == ["id", "note", "at"] and n == 25
