#!/usr/bin/env python
"""make_figures.py - write the figures of the three papers as SVG (and an HTML wrapper used to render PNG).

Usage:  python make_figures.py            (writes fig*.svg and fig*.html next to each paper.tex)
The PNG files are rendered from the HTML wrappers with a headless browser at 3x scale.
All curves are computed from the formulas of paper 1 with the illustrative parameters named in the paper.
"""
import math
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = "Arial, Helvetica, sans-serif"
MONO = "Consolas, 'Courier New', monospace"


class Svg:
    def __init__(self, w, h):
        self.w, self.h, self.out = w, h, []

    def box(self, x, y, w, h, fill="#ffffff", stroke="#222", dash=None, rx=5, sw=1.3):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        self.out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')

    def text(self, x, y, s, size=15, anchor="middle", weight="normal", style="normal", font=FONT, fill="#111", rotate=None):
        s = s.replace("&", "&amp;").replace("<", "&lt;")
        rot = f' transform="rotate({rotate} {x} {y})"' if rotate is not None else ""
        self.out.append(f'<text x="{x}" y="{y}" font-family="{font}" font-size="{size}" text-anchor="{anchor}" '
                        f'font-weight="{weight}" font-style="{style}" fill="{fill}"{rot}>{s}</text>')

    def line(self, x1, y1, x2, y2, stroke="#222", sw=1.3, dash=None, arrow=False, both=False):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        m = ' marker-end="url(#arr)"' if arrow or both else ""
        m += ' marker-start="url(#arr0)"' if both else ""
        self.out.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{stroke}" stroke-width="{sw}"{d}{m}/>')

    def path(self, d, stroke="#222", sw=1.3, dash=None, arrow=False, fill="none"):
        da = f' stroke-dasharray="{dash}"' if dash else ""
        m = ' marker-end="url(#arr)"' if arrow else ""
        self.out.append(f'<path d="{d}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{da}{m}/>')

    def dot(self, x, y, r=4, fill="#111"):
        self.out.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{fill}"/>')

    def save(self, folder, name):
        defs = ('<defs><marker id="arr" markerWidth="9" markerHeight="7" refX="8" refY="3.5" orient="auto">'
                '<polygon points="0 0, 9 3.5, 0 7" fill="#222"/></marker>'
                '<marker id="arr0" markerWidth="9" markerHeight="7" refX="1" refY="3.5" orient="auto">'
                '<polygon points="9 0, 0 3.5, 9 7" fill="#222"/></marker></defs>')
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w}" height="{self.h}" viewBox="0 0 {self.w} {self.h}">'
               f'<rect width="{self.w}" height="{self.h}" fill="#ffffff"/>{defs}{"".join(self.out)}</svg>')
        base = os.path.join(ROOT, folder, name)
        open(base + ".svg", "w", encoding="utf-8").write(svg)
        open(base + ".html", "w", encoding="utf-8").write(
            f'<!doctype html><html><body style="margin:0;background:#fff">{svg}</body></html>')
        print(f"{folder}/{name}.svg  {self.w}x{self.h}")


# ---------------------------------------------------------------- paper 1: model curves

def curves():
    s = Svg(700, 318)

    def panel(x0, title, xlabel, xr, yr, series, xticks, yticks, legend_dx=10):
        x1, y0, y1 = x0 + 262, 250, 40
        lx = lambda v: x0 + (math.log10(v) - math.log10(xr[0])) / (math.log10(xr[1]) - math.log10(xr[0])) * (x1 - x0)
        ly = lambda v: y0 - (math.log10(v) - math.log10(yr[0])) / (math.log10(yr[1]) - math.log10(yr[0])) * (y0 - y1)
        s.text((x0 + x1) / 2, 22, title, 15, weight="bold")
        for v, lab in xticks:
            s.line(lx(v), y0, lx(v), y1, stroke="#ddd", sw=1)
            s.text(lx(v), y0 + 18, lab, 13)
        for v, lab in yticks:
            s.line(x0, ly(v), x1, ly(v), stroke="#ddd", sw=1)
            s.text(x0 - 6, ly(v) + 4, lab, 13, anchor="end")
        s.box(x0, y1, x1 - x0, y0 - y1, fill="none", rx=0)
        s.text((x0 + x1) / 2, y0 + 40, xlabel, 14)
        for fn, dash, xmin, label, lpos in series:
            pts = []
            n = 160
            for i in range(n + 1):
                v = xr[0] * (xr[1] / xr[0]) ** (i / n)
                y = fn(v)
                if yr[0] <= y <= yr[1]:
                    pts.append(f"{lx(v):.1f},{ly(y):.1f}")
            s.out.append(f'<polyline points="{" ".join(pts)}" fill="none" stroke="#111" stroke-width="1.8"'
                         + (f' stroke-dasharray="{dash}"' if dash else "") + "/>")
            s.dot(lx(xmin), ly(fn(xmin)))
        for n_, (fn, dash, xmin, label, lpos) in enumerate(reversed(series) if legend_dx > 20 else series):
            yy = y1 + 20 + 19 * n_
            s.line(x0 + legend_dx, yy - 4, x0 + legend_dx + 34, yy - 4, stroke="#111", sw=1.8, dash=dash)
            s.text(x0 + legend_dx + 40, yy, label, 13, anchor="start")

    cd = 0.05
    long_, short = 3.588e-5, 9.838e-4
    task = lambda lam: (lambda t: cd / t + lam * t / 2)
    panel(58, "(a) Task-level waste", "work per task τ (s)", (1, 1000), (0.001, 1),
          [(task(long_), None, math.sqrt(2 * cd / long_), "long run", (300, 0.0026, "middle")),
           (task(short), "6 4", math.sqrt(2 * cd / short), "short run", (36, 0.07, "end"))],
          [(1, "1"), (10, "10"), (100, "100"), (1000, "1000")],
          [(0.001, "0.1%"), (0.01, "1%"), (0.1, "10%"), (1, "100%")])
    ch = 0.005
    item = lambda k: (lambda v: ch / v + (1 - math.exp(-k * v)))
    panel(418, "(b) Cost of an incremental run", "work per item s (s)", (0.01, 1000), (0.0005, 1),
          [(item(1e-2), "6 4", math.sqrt(ch / 1e-2), "κ = 1/100", (3.2, 0.25, "end")),
           (item(1e-3), None, math.sqrt(ch / 1e-3), "κ = 1/1000", (30, 0.0125, "start")),
           (item(1e-4), "2 3", math.sqrt(ch / 1e-4), "κ = 1/10000", (30, 0.0011, "start"))],
          [(0.01, "0.01"), (0.1, "0.1"), (1, "1"), (10, "10"), (100, "100"), (1000, "1000")],
          [(0.001, "0.1%"), (0.01, "1%"), (0.1, "10%"), (1, "100%")], legend_dx=60)
    s.text(14, 145, "share of useful work", 14, rotate=-90)
    s.text(376, 145, "share of a full run", 14, rotate=-90)
    s.save("01-item-granularity", "fig1")


# ---------------------------------------------------------------- paper 2: running example

def example():
    rows = [("list files", "source", "a", 0), ("render pages", "split", "a/0002", 1),
            ("recognize text", "map", "a/0002", 1), ("cut passages", "split", "a/0002/0007", 2),
            ("score passages", "map", "a/0002/0007", 2), ("collect per page", "merge", "a/0002", 1),
            ("collect per file", "merge", "a", 0), ("count by language", "aggregate", "en", None)]
    s = Svg(700, 326)
    top, rh = 44, 33
    col = [14, 178, 292, 470]
    dx = {0: 500, 1: 575, 2: 650}
    for x, label in zip(col[:3], ("Step", "Shape", "Example key")):
        s.text(x, 26, label, 15, anchor="start", weight="bold")
    s.text(575, 14, "Nesting depth", 15, weight="bold")
    for d in (0, 1, 2):
        s.text(dx[d], 32, str(d), 14)
        s.line(dx[d], top, dx[d], top + 7 * rh, stroke="#ccc", sw=1, dash="3 3")
    s.line(10, 38, 690, 38, sw=1.4)
    pts = []
    for i, (step, shape, key, depth) in enumerate(rows):
        y = top + i * rh
        if i % 2 == 1:
            s.box(10, y, 446, rh, fill="#f3f3f3", stroke="none", rx=0)
        cy = y + rh / 2 + 5
        s.text(col[0], cy, f"{i + 1}  {step}", 15, anchor="start")
        s.text(col[1], cy, shape, 15, anchor="start", style="italic")
        s.text(col[2], cy, key, 15, anchor="start", font=MONO)
        if depth is not None:
            pts.append((dx[depth], y + rh / 2))
    s.out.append('<polyline points="' + " ".join(f"{x},{y}" for x, y in pts) + '" fill="none" stroke="#111" stroke-width="2"/>')
    for x, y in pts:
        s.dot(x, y, 4.5)
    y8 = top + 7 * rh
    s.line(470, y8, 690, y8, sw=1, dash="5 4")
    s.dot(dx[0], y8 + rh / 2, 4.5, fill="#ffffff")
    s.out.append(f'<circle cx="{dx[0]}" cy="{y8 + rh / 2}" r="4.5" fill="#fff" stroke="#111" stroke-width="1.6"/>')
    s.text(dx[0] + 14, y8 + rh / 2 + 5, "new key space", 14, anchor="start", style="italic")
    s.line(10, top + 8 * rh + 4, 690, top + 8 * rh + 4, sw=1.4)
    s.save("02-provenance-algebra", "fig1")


# ---------------------------------------------------------------- paper 3: architecture and states

def architecture():
    s = Svg(700, 404)
    s.box(20, 12, 300, 36, fill="#f3f3f3")
    s.text(170, 35, "Users: web interface, API", 15)
    s.line(170, 48, 170, 84, arrow=True)
    s.box(20, 86, 300, 176)
    s.text(170, 108, "Server — decides what", 15, weight="bold")
    s.text(170, 132, "flows, operators, runs", 14)
    s.text(170, 152, "scheduler, catalog, quality checks", 14)
    s.box(40, 170, 260, 76, fill="#e9eef7")
    s.text(170, 198, "Ledger and cache index", 15, weight="bold")
    s.text(170, 220, "one record per run, step, item", 14)
    s.text(170, 238, "(document database)", 13, style="italic")
    s.box(400, 86, 280, 62)
    s.text(540, 110, "Driver, one per run", 15, weight="bold")
    s.text(540, 132, "decides who", 14)
    s.line(322, 117, 398, 117, both=True)
    s.text(360, 76, "claim, report, heartbeat", 14)
    s.line(540, 148, 540, 184, arrow=True)
    s.text(548, 171, "tasks, actors", 14, anchor="start")
    s.box(400, 186, 280, 112, dash="6 4")
    s.text(540, 208, "Ray cluster — decides where", 15, weight="bold")
    for x in (412, 500, 588):
        s.box(x, 226, 80, 56, fill="#f3f3f3")
        s.text(x + 40, 250, "worker", 14)
        s.text(x + 40, 268, "operator", 13, style="italic")
    s.line(540, 298, 540, 338, both=True)
    s.text(548, 323, "read, write atomically", 14, anchor="start")
    s.box(400, 340, 280, 56, fill="#f3f3f3")
    s.text(540, 363, "Storage: cold, warm, hot", 15, weight="bold")
    s.text(540, 383, "inputs, run outputs, results", 14)
    s.box(20, 340, 300, 56, fill="#f3f3f3")
    s.text(170, 363, "Data sources", 15, weight="bold")
    s.text(170, 383, "databases, lakehouse, vector, files", 14)
    s.line(170, 262, 170, 338, arrow=True)
    s.text(178, 305, "scans", 14, anchor="start")
    s.line(398, 286, 322, 344, both=True)
    s.text(352, 296, "connectors", 14, anchor="end")
    s.save("03-one-ledger", "fig1")


def states():
    s = Svg(700, 276)

    def node(x, y, w, label, fill="#ffffff", h=38):
        s.box(x, y, w, h, fill=fill, rx=19)
        s.text(x + w / 2, y + h / 2 + 5, label, 15)

    node(64, 104, 100, "pending")
    node(254, 104, 100, "running")
    node(446, 40, 90, "done", "#e9eef7")
    node(446, 168, 90, "failed", "#e9eef7")
    s.dot(22, 123, 5)
    s.line(27, 123, 62, 123, arrow=True)
    s.text(44, 112, "new", 13)
    s.line(164, 123, 252, 123, arrow=True)
    s.text(208, 114, "claim", 14)
    s.line(354, 112, 444, 66, arrow=True)
    s.text(386, 76, "result", 14)
    s.line(354, 134, 444, 180, arrow=True)
    s.text(410, 152, "last error", 14, anchor="start")
    s.path("M 304 142 C 290 204, 130 204, 114 144", arrow=True)
    s.text(209, 168, "error, lost lease, pause", 13)
    s.path("M 491 206 C 470 262, 130 262, 96 144", arrow=True, dash="6 4")
    s.text(300, 264, "retry requested", 14)
    s.box(566, 28, 124, 196, fill="none", dash="6 4")
    s.text(628, 18, "set at creation", 14, style="italic")
    node(578, 42, 100, "skipped", "#e9eef7", 36)
    node(578, 106, 100, "reused", "#e9eef7", 36)
    node(572, 170, 112, "upstream-failed", "#e9eef7", 36)
    s.save("03-one-ledger", "fig2")


if __name__ == "__main__":
    curves()
    example()
    architecture()
    states()
