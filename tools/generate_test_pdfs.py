"""Generate test PDFs with a text layer (like OCR output) and upload them to cold storage under loadtest/.

300 documents: 240 short (1-8 pages), 50 medium (10-60 pages), 10 long (150-400 pages). Pages hold paragraphs of
English-like text; some paragraphs are "bad OCR" (broken words, stray symbols), so chunk scores vary within a document.
Deterministic (seeded), so a re-run produces the same files.
"""
import io
import os
import random

import s3fs
from fpdf import FPDF

rnd = random.Random(42)
WORDS = ("the of and to in a is that for it as was with be by on not he this are or his from at which but have an they "
         "you were her all she there would their we him been has when who will more no if out so said what up its about "
         "into than them can only other new some could time these two may then do first any my now such like our over man "
         "me even most made after also did many before must through back years where much your way well down should because "
         "each just those people how too little state good very make world still own see men work long get here between both "
         "life being under never day same another know while last might us great old year off come since against go came "
         "right used take three invoice payment amount contract agreement service period total balance customer account "
         "report statement summary terms conditions annual quarter revenue expense delivery order number date signature").split()
TOPICS = ["contracts", "invoices", "reports", "statements", "letters", "manuals"]


def sentence():
    n = rnd.randint(6, 18)
    s = " ".join(rnd.choice(WORDS) for _ in range(n))
    return s[0].upper() + s[1:] + rnd.choice([".", ".", ".", "?", ";"])


def bad_ocr(text):
    """Break a paragraph like a poor scan: split words, swap letters for symbols, glue words together."""
    out = []
    for w in text.split():
        r = rnd.random()
        if r < 0.25:
            w = "".join(c if rnd.random() > 0.35 else rnd.choice("~^|#@{}[]0Il1") for c in w)
        elif r < 0.35:
            w = w[: len(w) // 2] + " " + w[len(w) // 2:]
        elif r < 0.42:
            w = w + rnd.choice(["", "-", "~"])
        out.append(w)
    return " ".join(out)


def make_pdf(title, pages, bad_share):
    pdf = FPDF()
    pdf.set_auto_page_break(True, margin=15)
    pdf.set_font("Helvetica", size=10)
    for p in range(1, pages + 1):
        pdf.add_page()
        pdf.set_font("Helvetica", "B", 12)
        pdf.multi_cell(0, 6, f"{title} - page {p}", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", size=10)
        for _ in range(rnd.randint(3, 6)):
            para = " ".join(sentence() for _ in range(rnd.randint(3, 7)))
            if rnd.random() < bad_share:
                para = bad_ocr(para)
            pdf.multi_cell(0, 5, para, new_x="LMARGIN", new_y="NEXT")
            pdf.ln(2)
    return bytes(pdf.output())


fs = s3fs.S3FileSystem(key=os.environ["S3_KEY"], secret=os.environ["S3_SECRET"], client_kwargs={"endpoint_url": os.environ["S3_URL"]})
plan = [(240, 1, 8), (50, 10, 60), (10, 150, 400)]
n = pages_total = 0
for count, lo, hi in plan:
    for _ in range(count):
        n += 1
        pages = rnd.randint(lo, hi)
        topic = rnd.choice(TOPICS)
        bad = rnd.choice([0.0, 0.05, 0.15, 0.3, 0.6])  # some documents are much worse scans than others
        key = f"cold/loadtest/{topic}/doc-{n:04d}.pdf"
        data = make_pdf(f"{topic.title()} document {n}", pages, bad)
        with fs.open(key, "wb") as f:
            f.write(data)
        pages_total += pages
        if n % 50 == 0:
            print(f"{n} documents, {pages_total} pages", flush=True)
print(f"done: {n} documents, {pages_total} pages")
