#!/usr/bin/env python
"""make_figures_04_10.py - the figures of papers 04 to 10 as SVG, HTML wrapper and PNG.

Usage:  python make_figures_04_10.py [--no-png]
Writes fig1.svg next to each paper's .tex, renders fig1.png from an HTML wrapper with a headless browser at 3x
scale (Chrome or Edge), and removes the wrapper. The curves of paper 05 are computed from the formulas in the paper;
no figure shows a measurement.
"""
import math
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_figures import ROOT, Svg  # noqa: E402

GREY = "#f3f3f3"
BLUE = "#e9eef7"
DARK = "#d4d4d4"


def node(s, x, y, w, h, kind, name, fill="#ffffff", extra=None, dash=None, rx=5):
    """A box with a small italic kind label, a name and an optional third line."""
    s.box(x, y, w, h, fill=fill, dash=dash, rx=rx)
    if extra is None:
        s.text(x + w / 2, y + h / 2 - 3, kind, 12, style="italic", fill="#444")
        s.text(x + w / 2, y + h / 2 + 15, name, 14, weight="bold")
    else:
        s.text(x + w / 2, y + 16, kind, 12, style="italic", fill="#444")
        s.text(x + w / 2, y + 34, name, 14, weight="bold")
        s.text(x + w / 2, y + 51, extra, 12)


# ---------------------------------------------------------------- paper 04: reachable set and predicted radius

def blast():
    s = Svg(700, 318)
    # what the impact page lists: everything downstream
    s.box(166, 14, 526, 272, fill="none", dash="7 5", rx=10)
    s.text(684, 34, "reachable in lineage: 5 nodes", 13, anchor="end", style="italic")
    # the changed table
    s.box(14, 96, 124, 124, fill=BLUE)
    s.text(76, 114, "Table", 12, style="italic", fill="#444")
    s.text(76, 132, "orders", 14, weight="bold")
    for i, f in enumerate(("id", "amount", "status", "note")):
        s.text(34, 154 + 18 * i, f, 13, anchor="start", font="Consolas, 'Courier New', monospace")
    s.line(30, 204, 70, 204, sw=1.6)
    s.text(78, 208, "dropped", 12, anchor="start", style="italic")
    # upper path: not affected by the drop
    node(s, 180, 60, 122, 60, "Flow", "clean-orders", extra="uses amount, status")
    node(s, 330, 67, 112, 46, "Exported", "orders-clean")
    node(s, 470, 60, 112, 60, "Flow", "weekly-report", extra="uses amount")
    node(s, 610, 67, 74, 46, "Folder", "reports")
    s.line(138, 136, 178, 100, arrow=True)
    s.line(302, 90, 328, 90, arrow=True)
    s.line(442, 90, 468, 90, arrow=True)
    s.line(582, 90, 608, 90, arrow=True)
    # lower path: reads the dropped field
    node(s, 180, 196, 122, 60, "Flow", "export-notes", fill=DARK, extra="uses id, note")
    node(s, 330, 203, 126, 46, "File folder", "notes-archive", fill=DARK)
    s.line(138, 180, 178, 216, arrow=True)
    s.line(302, 226, 328, 226, arrow=True)
    s.text(684, 232, "predicted radius: 2 nodes", 13, anchor="end", style="italic")
    s.box(566, 244, 16, 12, fill=DARK, rx=2)
    s.text(588, 255, "breaks or changes", 12, anchor="start")
    s.box(566, 264, 16, 12, fill="#ffffff", rx=2)
    s.text(588, 275, "not affected", 12, anchor="start")
    s.text(350, 308, "Change: the field note is dropped from the table orders.", 13, style="italic")
    s.save("04-blast-radius", "fig1")


# ---------------------------------------------------------------- paper 05: computed curves

def plot(s, x0, title, xlabel, xr, yr, series, xticks, yticks, logx=False):
    x1, y0, y1 = x0 + 262, 250, 40
    if logx:
        lx = lambda v: x0 + (math.log10(v) - math.log10(xr[0])) / (math.log10(xr[1]) - math.log10(xr[0])) * (x1 - x0)
    else:
        lx = lambda v: x0 + (v - xr[0]) / (xr[1] - xr[0]) * (x1 - x0)
    ly = lambda v: y0 - (v - yr[0]) / (yr[1] - yr[0]) * (y0 - y1)
    s.text((x0 + x1) / 2, 22, title, 15, weight="bold")
    for v, lab in xticks:
        s.line(lx(v), y0, lx(v), y1, stroke="#ddd", sw=1)
        s.text(lx(v), y0 + 18, lab, 13)
    for v, lab in yticks:
        s.line(x0, ly(v), x1, ly(v), stroke="#ddd", sw=1)
        s.text(x0 - 6, ly(v) + 4, lab, 13, anchor="end")
    s.box(x0, y1, x1 - x0, y0 - y1, fill="none", rx=0)
    s.text((x0 + x1) / 2, y0 + 40, xlabel, 14)
    n = 200
    for fn, dash, label in series:
        pts = []
        for i in range(n + 1):
            v = xr[0] * (xr[1] / xr[0]) ** (i / n) if logx else xr[0] + (xr[1] - xr[0]) * i / n
            y = min(max(fn(v), yr[0]), yr[1])
            pts.append(f"{lx(v):.1f},{ly(y):.1f}")
        s.out.append(f'<polyline points="{" ".join(pts)}" fill="none" stroke="#111" stroke-width="1.8"'
                     + (f' stroke-dasharray="{dash}"' if dash else "") + "/>")
    for k, (fn, dash, label) in enumerate(series):  # the legend, below the plot
        yy = y0 + 70 + 20 * k
        s.line(x0 + 20, yy - 4, x0 + 54, yy - 4, stroke="#111", sw=1.8, dash=dash)
        s.text(x0 + 62, yy, label, 13, anchor="start")


def twins():
    s = Svg(700, 376)
    diff = lambda phi: (lambda m: 1 - (1 - phi) ** m)
    plot(s, 58, "(a) Divergence after a fan-in", "members read by one output, m", (1, 10000), (0, 1),
         [(diff(0.1), None, "flip rate φ = 0.1"), (diff(0.01), "6 4", "φ = 0.01"), (diff(0.001), "2 3", "φ = 0.001")],
         [(1, "1"), (10, "10"), (100, "100"), (1000, "1000"), (10000, "10000")],
         [(0, "0"), (0.25, "0.25"), (0.5, "0.5"), (0.75, "0.75"), (1, "1")], logx=True)
    single = lambda q: 1 - q
    twin = lambda q: (1 - q) ** 2 / (q ** 2 + (1 - q) ** 2)
    flagged = lambda q: 2 * q * (1 - q)
    plot(s, 418, "(b) One run against two", "stability of the decision, q", (0.5, 1.0), (0, 0.5),
         [(single, None, "minority decision kept, one run"), (twin, "6 4", "minority decision kept, twins agree"),
          (flagged, "2 3", "items flagged, twins differ")],
         [(0.5, "0.5"), (0.6, "0.6"), (0.7, "0.7"), (0.8, "0.8"), (0.9, "0.9"), (1.0, "1")],
         [(0, "0"), (0.1, "0.1"), (0.2, "0.2"), (0.3, "0.3"), (0.4, "0.4"), (0.5, "0.5")])
    s.text(14, 145, "share of outputs that differ", 14, rotate=-90)
    s.text(376, 145, "share of items", 14, rotate=-90)
    s.save("05-run-it-twice", "fig1")


# ---------------------------------------------------------------- paper 06: placement of a check

def placement():
    s = Svg(700, 300)
    xs = [14, 130, 246, 362, 478]
    names = ["read", "reshape", "filter", "mask", "write"]
    notes = ["source", "casts amount", "status = paid", "hashes email", "sink"]
    kinds = ["", "defines the field", "selects rows", "transparent", "transparent"]
    y = 128
    for x, n, note, k in zip(xs, names, notes, kinds):
        s.box(x, y, 96, 50, fill=GREY if n in ("read", "write") else "#ffffff")
        s.text(x + 48, y + 21, n, 15, weight="bold")
        s.text(x + 48, y + 40, note, 12)
        if k:
            s.text(x + 48, y + 70, k, 12, style="italic")
    for x in xs[:-1]:
        s.line(x + 96, y + 25, x + 114, y + 25, arrow=True)
    s.box(594, y, 96, 50, fill=BLUE)
    s.text(642, y + 21, "Table", 12, style="italic", fill="#444")
    s.text(642, y + 40, "paid-orders", 14, weight="bold")
    s.line(574, y + 25, 592, y + 25, arrow=True)
    # the declared check
    s.box(520, 14, 170, 46, fill="#ffffff", dash="6 4")
    s.text(605, 33, "declared on the table:", 12, style="italic")
    s.text(605, 51, "amount ≥ 0, every row", 13, weight="bold")
    s.line(642, 60, 642, 126, arrow=True, dash="4 3")
    # pushback along the chain
    s.path("M 594 100 L 352 100", arrow=True, sw=1.6)
    s.text(474, 92, "moved back, same verdict", 12)
    s.path("M 338 100 L 236 100", arrow=True, sw=1.6, dash="6 4")
    s.text(288, 92, "stricter", 12)
    s.dot(346, 100, 5)
    s.out.append('<circle cx="230" cy="100" r="5" fill="#fff" stroke="#111" stroke-width="1.6"/>')
    # legend
    s.dot(30, 238, 5)
    s.text(42, 243, "earliest equivalent placement: after filter", 13, anchor="start")
    s.out.append('<circle cx="30" cy="262" r="5" fill="#fff" stroke="#111" stroke-width="1.6"/>')
    s.text(42, 267, "earliest sufficient placement: after reshape (may reject rows that filter would drop)", 13, anchor="start")
    s.text(42, 290, "blame: the last step that can introduce a violation, here reshape (or the source)", 13, anchor="start", style="italic")
    s.save("06-shift-left", "fig1")


# ---------------------------------------------------------------- paper 07: the catalog graph

def ontology():
    s = Svg(700, 344)

    def cls(x, y, w, label, fill="#ffffff", sub=None):
        s.box(x, y, w, 44, fill=fill, rx=22)
        if sub:
            s.text(x + w / 2, y + 19, label, 14, weight="bold")
            s.text(x + w / 2, y + 35, sub, 11, style="italic")
        else:
            s.text(x + w / 2, y + 27, label, 14, weight="bold")

    cls(14, 96, 96, "Source")
    cls(176, 96, 180, "Table", BLUE, "table, view, collection, folder")
    cls(430, 96, 96, "Column")
    cls(596, 96, 92, "DataType")
    cls(430, 200, 96, "Key", sub="primary, foreign")
    cls(14, 282, 96, "Flow", GREY)
    cls(176, 282, 180, "Step", GREY, "recorded in the lock of a run")
    s.line(110, 118, 174, 118, arrow=True)
    s.text(142, 110, "holds", 12)
    s.line(356, 118, 428, 118, arrow=True)
    s.text(392, 110, "hasColumn", 12)
    s.line(526, 118, 594, 118, arrow=True)
    s.text(560, 110, "hasType", 12)
    s.line(478, 140, 478, 198, arrow=True)
    s.text(486, 174, "hasKey", 12, anchor="start")
    s.path("M 430 222 C 380 222, 345 190, 336 144", arrow=True)
    s.text(392, 244, "references", 12)
    s.line(110, 304, 174, 304, arrow=True)
    s.text(142, 296, "hasStep", 12)
    s.line(290, 282, 290, 143, arrow=True)
    s.text(298, 218, "writes", 12, anchor="start")
    s.line(242, 140, 242, 280, arrow=True)
    s.text(234, 218, "reads", 12, anchor="end")
    # lineage between tables: recorded (solid) and to be predicted (dashed)
    s.path("M 240 96 C 230 56, 302 56, 292 94", arrow=True, sw=1.6)
    s.text(196, 66, "derivedFrom, recorded", 12, anchor="end")
    s.path("M 206 98 C 160 12, 372 12, 326 96", arrow=True, sw=1.6, dash="6 4")
    s.text(352, 40, "derivedFrom, to predict", 12, anchor="start", style="italic")
    # evidence between columns
    s.path("M 500 96 C 516 60, 440 60, 456 94", arrow=True, dash="2 3")
    s.text(530, 72, "sameName, sameType", 12, anchor="start")
    s.box(404, 262, 288, 72, fill="none", dash="6 4")
    s.text(414, 282, "from a scan: sources, tables, columns, keys", 12, anchor="start")
    s.text(414, 302, "from runs: flows, steps, reads, writes", 12, anchor="start")
    s.text(414, 322, "computed: evidence between columns", 12, anchor="start")
    s.save("07-lineage-inference", "fig1")


# ---------------------------------------------------------------- paper 08: labels along two flows

def policies():
    s = Svg(700, 300)
    y = 96
    node(s, 14, y, 112, 60, "Table", "customers", BLUE, extra="email: personal")
    node(s, 160, y, 120, 60, "Flow", "build-profiles", extra="read, derive")
    node(s, 314, y, 112, 60, "Exported", "profiles", BLUE, extra="label: personal")
    node(s, 460, y, 126, 60, "Flow", "publish-sample", extra="read, publish")
    node(s, 620, y + 7, 70, 46, "Folder", "samples", BLUE)
    for a, b in ((126, 158), (280, 312), (426, 458), (586, 618)):
        s.line(a, y + 30, b, y + 30, arrow=True)
    s.text(655, y + 72, "tag: public", 12)
    # the scopes of the two local checks
    s.box(6, 60, 428, 118, fill="none", dash="7 5", rx=10)
    s.text(16, 52, "checked when build-profiles is saved", 13, anchor="start", style="italic")
    s.box(306, 76, 390, 122, fill="none", dash="2 4", rx=10)
    s.text(690, 218, "checked when publish-sample is saved", 13, anchor="end", style="italic")
    s.text(350, 22, "Policy: no path from a field labelled personal to a dataset tagged public, unless it passes a masking step.", 12.5)
    s.line(370, 198, 370, 236, sw=1.2, dash="3 3")
    s.text(370, 254, "the label of profiles is all that the second", 12.5)
    s.text(370, 272, "check needs to know about the first flow", 12.5)
    s.text(116, 254, "with mask(email) in build-profiles,", 12.5)
    s.text(116, 272, "profiles carries no label: both pass", 12.5)
    s.save("08-policies-as-lineage-constraints", "fig1")


# ---------------------------------------------------------------- paper 09: the record and its channels

def channels():
    s = Svg(700, 318)
    s.box(14, 14, 300, 290, fill="#ffffff")
    s.text(164, 36, "Ledger record (run, step, key)", 15, weight="bold")
    rows = [("key, parent key", "C1 names, C5 structure"),
            ("input location, size", "C4 linkage by size"),
            ("input fingerprint", "C2 hash test"),
            ("state: done, reused, skipped", "C3 cache probe"),
            ("fields: score, language, rows", "C4 linkage by values"),
            ("output location, content hash", "C2 hash test after replay"),
            ("start, end, duration", "C3 timing"),
            ("kept after the files are deleted", "C6 persistence")]
    y0 = 62
    for i, (attr, ch) in enumerate(rows):
        y = y0 + 30 * i
        if i % 2 == 0:
            s.box(22, y - 16, 284, 28, fill=GREY, stroke="none", rx=0)
        s.text(32, y + 3, attr, 13.5, anchor="start")
        s.line(314, y - 2, 368, y - 2, arrow=True, sw=1.1)
        s.text(376, y + 3, ch, 13.5, anchor="start")
    s.line(560, 44, 560, 290, stroke="#bbb", sw=1)
    s.text(630, 36, "Observer", 14, weight="bold")
    for i, (lab, sub) in enumerate((("L1", "datasets and flows"), ("L2", "item ledger"), ("L3", "ledger, may run flows"))):
        y = 74 + 78 * i
        s.box(574, y, 112, 54, fill=BLUE if i else GREY)
        s.text(630, y + 22, lab, 14, weight="bold")
        s.text(630, y + 41, sub, 11)
    s.save("09-what-the-ledger-reveals", "fig1")


# ---------------------------------------------------------------- paper 10: the loop

def loop():
    s = Svg(700, 330)
    s.box(14, 22, 168, 50, fill=GREY)
    s.text(98, 43, "Task", 15, weight="bold")
    s.text(98, 61, "in natural language", 12)
    s.box(14, 118, 168, 60, fill="#ffffff")
    s.text(98, 143, "Generator", 15, weight="bold")
    s.text(98, 162, "language model, untrusted", 12)
    s.line(98, 72, 98, 116, arrow=True)
    s.box(228, 118, 160, 60, fill="#ffffff", dash="6 4")
    s.text(308, 143, "Candidate flow", 15, weight="bold")
    s.text(308, 162, "steps, inputs, parameters", 12)
    s.line(182, 148, 226, 148, arrow=True)
    # verifier stack
    s.box(432, 22, 256, 250, fill=BLUE)
    s.text(560, 44, "Verifier stack, trusted", 15, weight="bold")
    levels = [("V1 structure", "the flow validator"), ("V2 kinds", "output against input kind"),
              ("V3 sample run", "a few source items"), ("V4 checks", "rules as postconditions")]
    for i, (a, b) in enumerate(levels):
        y = 58 + 52 * i
        s.box(444, y, 232, 42, fill="#ffffff")
        s.text(454, y + 26, a, 14, anchor="start", weight="bold")
        s.text(668, y + 26, b, 12, anchor="end")
        if i:
            s.line(560, y - 10, 560, y - 1, arrow=True, sw=1.1)
    s.line(388, 148, 430, 148, arrow=True)
    # feedback
    s.path("M 432 236 C 330 262, 160 262, 108 181", arrow=True, sw=1.6)
    s.text(272, 270, "diagnostics: step, rule, message", 13)
    # accepted
    s.box(492, 290, 136, 34, fill=GREY)
    s.text(560, 312, "Accepted flow", 15, weight="bold")
    s.line(560, 272, 560, 288, arrow=True)
    # registry
    s.box(228, 22, 160, 50, fill=GREY)
    s.text(308, 43, "Operator registry", 14, weight="bold")
    s.text(308, 61, "contracts", 12)
    s.path("M 228 56 C 204 64, 176 90, 160 116", arrow=True, dash="3 3")
    s.line(388, 47, 430, 47, arrow=True, dash="3 3")
    s.save("10-verifier-in-the-loop", "fig1")


FIGS = [("04-blast-radius", blast), ("05-run-it-twice", twins), ("06-shift-left", placement),
        ("07-lineage-inference", ontology), ("08-policies-as-lineage-constraints", policies),
        ("09-what-the-ledger-reveals", channels), ("10-verifier-in-the-loop", loop)]

BROWSERS = [r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            "/usr/bin/chromium", "/usr/bin/google-chrome"]


def render(folder, name, w, h):
    """PNG at 3x from the HTML wrapper, then remove the wrapper."""
    base = os.path.join(ROOT, folder, name)
    exe = next((b for b in BROWSERS if os.path.exists(b)), None)
    if not exe:
        print("no headless browser found: PNG not rendered")
        return
    subprocess.run([exe, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=3",
                    f"--window-size={w},{h}", "--default-background-color=FFFFFFFF", f"--screenshot={base}.png",
                    "file:///" + (base + ".html").replace("\\", "/").replace(" ", "%20")],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    os.remove(base + ".html")


if __name__ == "__main__":
    only = [a for a in sys.argv[1:] if not a.startswith("--")]
    for folder, fn in FIGS:
        if only and not any(o in folder for o in only):
            continue
        os.makedirs(os.path.join(ROOT, folder), exist_ok=True)
        fn()
        if "--no-png" not in sys.argv:
            svg = open(os.path.join(ROOT, folder, "fig1.svg"), encoding="utf-8").read()
            w = int(svg.split('width="')[1].split('"')[0])
            h = int(svg.split('height="')[1].split('"')[0])
            render(folder, "fig1", w, h)
