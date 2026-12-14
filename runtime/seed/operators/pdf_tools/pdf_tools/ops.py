"""Example step logic for the PDF flow. Each class handles ONE item (or one batch) — no Ray code.

PdfText stands in for a real OCR engine: it extracts the text layer with pypdf. For image-only PDFs,
replace the body of `process` with an OCR engine (Tesseract, PaddleOCR, ...) packaged in a container
image, and give the step `resources: {num_gpus: 1}` and `strategy: ray_actors`.
"""

from __future__ import annotations

import io
import re

from flowsdk import Operator, param


class PdfText(Operator):
    name = "pdf_text"
    version = "1.0.1"
    description = "Extract the text of a PDF as markdown (one section per page)."
    category = "document"
    input_kind = "file"
    output_ext = ".md"
    resources = {"num_cpus": 1}
    params = {"page_marker": param(True, description="Add a '<!-- page N -->' marker before each page")}

    def setup(self, ctx):
        from pypdf import PdfReader  # loaded once per worker

        self.Reader = PdfReader

    def process(self, pdf, ctx):
        reader = self.Reader(io.BytesIO(pdf.read_bytes()))
        parts = []
        for i, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            parts.append((f"<!-- page {i} -->\n" if self.p["page_marker"] else "") + text)
        return "\n\n".join(parts) + "\n"


class MdChunker(Operator):
    name = "md_chunker"
    version = "1.0.1"
    description = "Split markdown into chunks of about max_chars characters, on paragraph boundaries."
    category = "text"
    shape = "split"
    input_kind = "text"
    params = {"max_chars": param(600, description="Target chunk size in characters")}

    def process(self, md, ctx):
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", md) if p.strip()]
        chunk = ""
        for p in paragraphs:
            if chunk and len(chunk) + len(p) + 2 > self.p["max_chars"]:
                yield {"text": chunk}
                chunk = ""
            chunk = f"{chunk}\n\n{p}" if chunk else p
        if chunk:
            yield {"text": chunk}


_WORD = re.compile(r"[A-Za-z0-9]+")


class ChunkScore(Operator):
    name = "chunk_score"
    version = "1.0.1"
    description = "Score OCR quality of each chunk (0..1) from word shape heuristics."
    category = "quality"
    input_kind = "json"
    output_ext = ".json"

    def _score(self, text: str) -> float:
        words = _WORD.findall(text)
        if not words:
            return 0.0
        bad = 0
        for w in words:
            letters, digits = sum(c.isalpha() for c in w), sum(c.isdigit() for c in w)
            if letters and digits:  # "c0ntract", "1nvoice": digits inside words
                bad += 1
            elif letters > 3 and not re.search(r"[aeiouyAEIOUY]", w):
                bad += 1
            elif "rn" in w and w.lower().replace("rn", "m") in COMMON:
                bad += 1
        bad += len(re.findall(r"\w-\n\w", text))  # hyphenation broken across lines
        # each suspicious word costs a fixed 0.25 plus its share of the chunk: one error -> below 0.75
        return round(max(0.0, 1.0 - 0.25 * bad - 2.0 * bad / len(words)), 3)

    def process_batch(self, chunks, ctx):
        return [{**c, "score": self._score(c.get("text", ""))} for c in chunks]


COMMON = {"payment", "amount", "summary", "terms", "time", "name", "number", "statement", "assessment", "company", "documents", "comment"}
FIXES = [(re.compile(r"(\w)-\n(\w)"), r"\1\2"), (re.compile(r"[ \t]{2,}"), " ")]


class FixOcr(Operator):
    name = "fix_ocr"
    version = "1.0.1"
    description = "Correct common OCR errors (digits inside words, rn->m, broken hyphenation). Stand-in for an LLM corrector."
    category = "quality"
    input_kind = "json"
    output_ext = ".json"
    params = {"dictionary": param([], description="Extra words used to resolve rn/m confusions (empty: only the built-in list)")}

    def setup(self, ctx):
        self.words = COMMON | {str(w).lower() for w in self.p["dictionary"] or []}

    def _fix_word(self, w: str) -> str:
        if any(c.isalpha() for c in w) and any(c.isdigit() for c in w):
            w = w.replace("0", "o").replace("1", "l").replace("5", "s")
        if "rn" in w and w.lower().replace("rn", "m") in self.words:
            w = w.replace("rn", "m")
        return w

    def process(self, chunk, ctx):
        text = chunk.get("text", "")
        for rx, rep in FIXES:
            text = rx.sub(rep, text)
        fixed = _WORD.sub(lambda m: self._fix_word(m.group(0)), text)
        changes = sum(1 for a, b in zip(_WORD.findall(chunk.get("text", "")), _WORD.findall(fixed)) if a != b)
        # neighbour chunks arrive read-only in chunk["context"] (prev/next) when the step sets `context`
        return {**chunk, "text": fixed, "corrected": True, "changes": changes}
