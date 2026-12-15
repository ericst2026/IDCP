#!/usr/bin/env python
"""tex2docx.py - turn paper.tex (the small LaTeX subset these papers use) into paper.docx.

Usage:  python tex2docx.py path/to/paper.tex            (writes path/to/paper.docx)

Standard library only. Supported: llncs title block, abstract + keywords, sections, paragraphs, itemize /
enumerate, numbered equations and \\[ \\] displays (as real Word equations), theorem-like environments, proof,
tables (booktabs), figures (PNG), \\cite / \\ref / \\eqref, thebibliography. Anything else stops with an error,
so a typo in the LaTeX is caught here.
"""
import os
import re
import struct
import sys
import zipfile

TEXT_W = 9070  # text width in twentieths of a point (A4, 2.5 cm margins)
EMU = 635


def esc(t):
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def group(s, i):
    """s[i] is '{': return (content, index after the closing brace)."""
    if i >= len(s) or s[i] != "{":
        raise ValueError("expected { near: " + s[max(0, i - 30):i + 30])
    depth, j = 0, i
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return s[i + 1:j], j + 1
        j += 1
    raise ValueError("unbalanced { near: " + s[i:i + 60])


# ------------------------------------------------------------------ math -> OMML

GREEK = dict(alpha="α", beta="β", gamma="γ", delta="δ", epsilon="ϵ", varepsilon="ε", zeta="ζ", eta="η", theta="θ",
             kappa="κ", mu="μ", nu="ν", xi="ξ", pi="π", rho="ρ", sigma="σ", tau="τ", phi="ϕ", varphi="φ", chi="χ",
             psi="ψ", omega="ω", Gamma="Γ", Delta="Δ", Theta="Θ", Lambda="Λ", Pi="Π", Sigma="Σ", Phi="Φ", Omega="Ω")
GREEK["lambda"] = "λ"
SYM = dict(cdot="⋅", times="×", le="≤", leq="≤", ge="≥", geq="≥", neq="≠", ne="≠", approx="≈", ll="≪", gg="≫",
           notin="∉", subseteq="⊆", subset="⊂", supseteq="⊇", cup="∪", cap="∩", to="→", mapsto="↦",
           rightarrow="→", Rightarrow="⇒", Leftrightarrow="⇔", iff="⇔", infty="∞", ldots="…", dots="…",
           cdots="⋯", circ="∘", bowtie="⋈", sqcup="⊔", uplus="⊎", emptyset="∅", varnothing="∅", forall="∀",
           exists="∃", mid="∣", setminus="∖", pm="±", sim="∼", propto="∝", langle="⟨", rangle="⟩", lceil="⌈",
           rceil="⌉", lfloor="⌊", rfloor="⌋", star="⋆", ast="∗", ell="ℓ", partial="∂", prime="′",
           rightsquigarrow="⇝", leadsto="⇝", triangleq="≜", equiv="≡", land="∧", lor="∨", neg="¬", top="⊤",
           bot="⊥", oplus="⊕", otimes="⊗", bigcup="⋃", bigoplus="⨁", biguplus="⨄", sum="∑", prod="∏",
           leftarrow="←", preceq="⪯", prec="≺", succ="≻", parallel="∥", vdash="⊢", models="⊨", dagger="†",
           square="□", Box="□", lbrace="{", rbrace="}", vert="|", Vert="‖", colon=":", nmid="∤", wedge="∧", vee="∨", div="÷")
SYM["in"] = "∈"
FUNCS = {"min", "max", "log", "ln", "exp", "Pr", "lim", "sup", "inf", "arg", "gcd", "det", "bmod"}
IGNORE = {"left", "right", "bigl", "bigr", "Bigl", "Bigr", "big", "Big", "biggl", "biggr", "displaystyle",
          "limits", "nolimits", "nonumber", "textstyle"}
SPACE = {"quad": "\u2003", "qquad": "\u2003\u2003", ",": "\u2009", ";": "\u2005", ":": "\u2005", "!": "", " ": " "}
CAL = dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵"))
BB = dict(N="ℕ", R="ℝ", Z="ℤ", Q="ℚ", C="ℂ", E="𝔼", P="ℙ", K="𝕂")
ACC = {"hat": "\u0302", "tilde": "\u0303", "bar": "\u0304", "vec": "\u20d7", "dot": "\u0307"}


def mrun(t, sty=None, nor=False):
    pr = ""
    if nor:
        pr = "<m:rPr><m:nor/></m:rPr>"
    elif sty:
        pr = f'<m:rPr><m:sty m:val="{sty}"/></m:rPr>'
    return f'<m:r>{pr}<m:t xml:space="preserve">{esc(t)}</m:t></m:r>'


class Math:
    def __init__(self, s):
        self.s, self.i = s.strip(), 0

    def peek(self):
        return self.s[self.i] if self.i < len(self.s) else ""

    def ws(self):
        while self.peek() in (" ", "\n", "\t") and self.peek():
            self.i += 1

    def arg(self):
        """One argument: a braced group or a single token."""
        self.ws()
        if self.peek() == "{":
            body, self.i = group(self.s, self.i)
            return Math(body).seq()
        return self.atom()

    def raw(self):
        self.ws()
        body, self.i = group(self.s, self.i)
        return body

    def seq(self):
        out = []
        while self.i < len(self.s):
            self.ws()
            if not self.peek():
                break
            base = self.atom()
            self.ws()
            sub = sup = None
            while self.peek() in ("_", "^"):
                which = self.peek()
                self.i += 1
                val = self.arg()
                if which == "_":
                    sub = val
                else:
                    sup = val
                self.ws()
            if sub is not None and sup is not None:
                base = f"<m:sSubSup><m:e>{base}</m:e><m:sub>{sub}</m:sub><m:sup>{sup}</m:sup></m:sSubSup>"
            elif sub is not None:
                base = f"<m:sSub><m:e>{base}</m:e><m:sub>{sub}</m:sub></m:sSub>"
            elif sup is not None:
                base = f"<m:sSup><m:e>{base}</m:e><m:sup>{sup}</m:sup></m:sSup>"
            out.append(base)
        return "".join(out)

    def atom(self):
        c = self.peek()
        if c == "{":
            body, self.i = group(self.s, self.i)
            return Math(body).seq()
        if c == "\\":
            m = re.match(r"\\([A-Za-z]+|.)", self.s[self.i:])
            name = m.group(1)
            self.i += len(m.group(0))
            if name in IGNORE:
                self.ws()
                if name in ("left", "right") and self.peek() == ".":
                    self.i += 1
                return ""
            if name in GREEK:
                return mrun(GREEK[name])
            if name in SYM:
                return mrun(SYM[name])
            if name in SPACE:
                return mrun(SPACE[name]) if SPACE[name] else ""
            if name in FUNCS:
                return mrun("mod" if name == "bmod" else name, "p")
            if name in ("frac", "tfrac", "dfrac"):
                a, b = self.arg(), self.arg()
                return f"<m:f><m:num>{a}</m:num><m:den>{b}</m:den></m:f>"
            if name == "sqrt":
                a = self.arg()
                return f'<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>{a}</m:e></m:rad>'
            if name in ACC:
                a = self.arg()
                return f'<m:acc><m:accPr><m:chr m:val="{ACC[name]}"/></m:accPr><m:e>{a}</m:e></m:acc>'
            if name == "overline":
                a = self.arg()
                return f'<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>{a}</m:e></m:bar>'
            if name in ("mathrm", "operatorname", "mathsf", "mathtt", "textsc"):
                return mrun(untex(self.raw()), "p")
            if name in ("text", "textrm", "mbox"):
                return mrun(untex(self.raw()), nor=True)
            if name == "textit" or name == "mathit":
                return mrun(untex(self.raw()), "i")
            if name == "mathbf" or name == "boldsymbol":
                return mrun(untex(self.raw()), "b")
            if name == "mathcal":
                return mrun("".join(CAL.get(ch, ch) for ch in self.raw()), "p")
            if name == "mathbb":
                return mrun("".join(BB.get(ch, ch) for ch in self.raw()), "p")
            if name in ("{", "}", "%", "&", "#", "_", "$"):
                return mrun(name)
            if name == "|":
                return mrun("‖")
            if name == "\\":
                return mrun("\u2003")
            raise ValueError(f"math: unknown command \\{name} in: {self.s[:80]}")
        self.i += 1
        if c == "'":
            return mrun("′")
        if c == "-":
            return mrun("−")
        if c == "~":
            return mrun("\u00a0")
        if c == "*":
            return mrun("∗")
        return mrun(c)


def untex(t):
    """Plain text inside \\text{...} or \\mathrm{...}."""
    return t.replace("\\_", "_").replace("\\%", "%").replace("\\&", "&").replace("~", "\u00a0").replace("\\ ", " ").replace("\\,", "\u2009")


def omml(s):
    return f"<m:oMath>{Math(s).seq()}</m:oMath>"


# ------------------------------------------------------------------ inline text -> runs

TEXTSYM = {"ldots": "…", "dots": "…", "S": "§", "textrightarrow": "→", "textasciitilde": "~", "textbackslash": "\\",
           "quad": "\u2003", "qquad": "\u2003\u2003", "LaTeX": "LaTeX", "textbar": "|", "textless": "<",
           "textgreater": ">", "times": "×", "textendash": "–", "textemdash": "—", "copyright": "©"}
ACCENT = {'"': "̈", "'": "́", "`": "̀", "^": "̂", "~": "̃", "c": "̧", "v": "̌"}
SKIP = {"noindent", "medskip", "smallskip", "bigskip", "centering", "qed", "maketitle", "newpage", "clearpage",
        "sloppy", "par", "hfill", "@", "-", "/", "protect", "raggedright", "small", "footnotesize", "normalsize"}


class Doc:
    def __init__(self):
        self.labels = {}
        self.cites = {}

    def run(self, text, b=False, i=False, code=False, sup=False):
        if not text:
            return ""
        pr = ""
        if code:
            pr += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>'
        if b:
            pr += "<w:b/>"
        if i:
            pr += "<w:i/>"
        if code:
            pr += '<w:sz w:val="19"/>'
        if sup:
            pr += '<w:vertAlign w:val="superscript"/>'
        pr = f"<w:rPr>{pr}</w:rPr>" if pr else ""
        return f'<w:r>{pr}<w:t xml:space="preserve">{esc(text)}</w:t></w:r>'

    def inline(self, s, b=False, i=False, code=False, sup=False):
        out, buf, k = [], [], 0

        def flush():
            if buf:
                out.append(self.run("".join(buf), b, i, code, sup))
                buf.clear()

        s = re.sub(r"\s+", " ", s)
        while k < len(s):
            c = s[k]
            if c == "$":
                j = k + 1
                while s[j] != "$" or s[j - 1] == "\\":
                    j += 1
                flush()
                out.append(omml(s[k + 1:j]))
                k = j + 1
            elif c == "\\":
                m = re.match(r"\\([A-Za-z]+\*?|.)", s[k:])
                name = m.group(1)
                k += len(m.group(0))
                if name in ("textbf", "emph", "textit", "texttt", "textsc", "textsf", "mbox", "textrm",
                            "textsuperscript", "url", "path"):
                    while k < len(s) and s[k] == " " and name not in ("texttt",):
                        k += 1
                    body, k = group(s, k)
                    flush()
                    if name == "textbf":
                        out.append(self.inline(body, True, i, code, sup))
                    elif name in ("emph", "textit"):
                        out.append(self.inline(body, b, not i if name == "emph" else True, code, sup))
                    elif name in ("texttt", "url", "path"):
                        out.append(self.inline(body, b, i, True, sup))
                    elif name == "textsuperscript":
                        out.append(self.inline(body, b, i, code, True))
                    else:
                        out.append(self.inline(body, b, i, code, sup))
                elif name == "cite":
                    body, k = group(s, k)
                    keys = [x.strip() for x in body.split(",")]
                    for key in keys:
                        if key not in self.cites:
                            raise ValueError(f"\\cite of unknown key {key}")
                    buf.append("[" + ", ".join(str(n) for n in sorted(self.cites[key] for key in keys)) + "]")
                elif name in ("ref", "eqref"):
                    body, k = group(s, k)
                    if body not in self.labels:
                        raise ValueError(f"\\ref to unknown label {body}")
                    buf.append(f"({self.labels[body]})" if name == "eqref" else str(self.labels[body]))
                elif name == "label":
                    _, k = group(s, k)
                elif name in ACCENT:
                    if k < len(s) and s[k] == "{":
                        base, k = group(s, k)
                    else:
                        base, k = s[k], k + 1
                    import unicodedata
                    buf.append(unicodedata.normalize("NFC", base + ACCENT[name]))
                elif name in ("%", "&", "_", "#", "$", "{", "}"):
                    buf.append(name)
                elif name == " ":
                    buf.append(" ")
                elif name == ",":
                    buf.append("\u2009")
                elif name == "\\":
                    buf.append(" ")
                elif name in TEXTSYM:
                    buf.append(TEXTSYM[name])
                    if k < len(s) and s[k:k + 2] == "{}":
                        k += 2
                elif name in SKIP:
                    pass
                else:
                    raise ValueError(f"text: unknown command \\{name} near: {s[max(0, k - 40):k + 40]}")
            elif c == "~":
                buf.append("\u00a0")
                k += 1
            elif c == "-" and s[k:k + 3] == "---":
                buf.append("—")
                k += 3
            elif c == "-" and s[k:k + 2] == "--":
                buf.append("–")
                k += 2
            elif c == "`":
                if s[k:k + 2] == "``":
                    buf.append("“")
                    k += 2
                else:
                    buf.append("‘")
                    k += 1
            elif c == "'" and not code:
                if s[k:k + 2] == "''":
                    buf.append("”")
                    k += 2
                else:
                    buf.append("’")
                    k += 1
            elif c in "{}":
                k += 1  # bare grouping braces
            else:
                buf.append(c)
                k += 1
        flush()
        return "".join(out)


# ------------------------------------------------------------------ blocks

THM = {"theorem": "Theorem", "proposition": "Proposition", "corollary": "Corollary", "lemma": "Lemma",
       "definition": "Definition", "example": "Example", "remark": "Remark"}
ENVS = set(THM) | {"proof", "itemize", "enumerate", "equation", "table", "figure", "thebibliography", "abstract"}


def strip_comments(src):
    return "\n".join(re.sub(r"(?<!\\)%.*$", "", ln) for ln in src.split("\n"))


def para(xml, style=None, extra=""):
    pr = (f'<w:pStyle w:val="{style}"/>' if style else "") + extra
    return f"<w:p>{'<w:pPr>' + pr + '</w:pPr>' if pr else ''}{xml}</w:p>"


class Converter:
    def __init__(self, path):
        self.dir = os.path.dirname(os.path.abspath(path))
        self.src = strip_comments(open(path, encoding="utf-8").read())
        self.doc = Doc()
        self.counters = {"sec": [0, 0, 0], "eq": 0, "table": 0, "figure": 0}
        self.counters.update({k: 0 for k in THM})
        self.body = []      # callables producing xml (run after all labels are known)
        self.media = []     # (name, bytes)
        self.nums = 2       # numbering ids used so far (1 = bullets, 2+ = one per numbered list)
        self.title = self.cmd("title")
        self.author = self.cmd("author")
        self.institute = self.cmd("institute")

    def cmd(self, name):
        m = re.search(r"\\" + name + r"\s*(?=\{)", self.src)
        return group(self.src, m.end())[0] if m else ""

    def label_in(self, text, value):
        for m in re.finditer(r"\\label\{([^}]*)\}", text):
            self.doc.labels[m.group(1)] = value
        return re.sub(r"\\label\{[^}]*\}", "", text)

    def emit(self, fn):
        self.body.append(fn)

    # -- parsing
    def parse(self):
        src = self.src
        bib = re.search(r"\\begin\{thebibliography\}\{[^}]*\}(.*?)\\end\{thebibliography\}", src, re.S)
        self.bib = []
        if bib:
            parts = re.split(r"\\bibitem\{([^}]*)\}", bib.group(1))
            for n in range(1, len(parts), 2):
                self.doc.cites[parts[n].strip()] = len(self.bib) + 1
                self.bib.append(parts[n + 1].strip())
            src = src[:bib.start()] + src[bib.end():]
        body = src.split("\\begin{document}", 1)[1].split("\\end{document}", 1)[0]
        ab = re.search(r"\\begin\{abstract\}(.*?)\\end\{abstract\}", body, re.S)
        self.abstract, self.keywords = "", ""
        if ab:
            text = ab.group(1)
            kw = re.search(r"\\keywords\s*(?=\{)", text)
            if kw:
                self.keywords, end = group(text, kw.end())
                text = text[:kw.start()] + text[end:]
            self.abstract = text.strip()
            body = body[:ab.start()] + body[ab.end():]
        for name in ("title", "author", "institute", "titlerunning", "authorrunning", "email"):
            while True:
                m = re.search(r"\\" + name + r"\s*(?=\{)", body)
                if not m:
                    break
                body = body[:m.start()] + body[group(body, m.end())[1]:]
        self.blocks(body.split("\n"))

    def blocks(self, lines, indent=False):
        i, buf = 0, []

        def flush():
            text = " ".join(x.strip() for x in buf).strip()
            buf.clear()
            if text:
                self.paragraph(text)

        while i < len(lines):
            ln = lines[i].strip()
            m = re.match(r"\\begin\{(\w+)\}", ln)
            if not ln:
                flush()
            elif m and m.group(1) in ENVS:
                flush()
                env, depth, j = m.group(1), 0, i
                inner = []
                while True:
                    cur = lines[j]
                    depth += len(re.findall(r"\\begin\{" + env + r"\}", cur)) - len(re.findall(r"\\end\{" + env + r"\}", cur))
                    inner.append(cur)
                    if depth == 0:
                        break
                    j += 1
                    if j >= len(lines):
                        raise ValueError(f"\\begin{{{env}}} without \\end: {ln}")
                text = "\n".join(inner)
                text = re.sub(r"^\s*\\begin\{" + env + r"\}", "", text, count=1)
                text = re.sub(r"\\end\{" + env + r"\}\s*$", "", text, count=1)
                self.env(env, text)
                i = j
            elif m:
                raise ValueError(f"unsupported environment: {ln}")
            elif ln.startswith("\\[") or ln == "\\]":
                flush()
                j, inner = i, []
                while "\\]" not in lines[j]:
                    inner.append(lines[j])
                    j += 1
                inner.append(lines[j])
                math = "\n".join(inner).replace("\\[", "").replace("\\]", "")
                self.display(math, None)
                i = j
            elif re.match(r"\\(section|subsection|subsubsection)\*?\{", ln):
                flush()
                self.heading(ln)
            else:
                buf.append(ln)
            i += 1
        flush()

    def heading(self, ln):
        m = re.match(r"\\(section|subsection|subsubsection)(\*?)", ln)
        level = ["section", "subsection", "subsubsection"].index(m.group(1))
        title, end = group(ln, m.end())
        num = ""
        if not m.group(2):
            c = self.counters["sec"]
            c[level] += 1
            for k in range(level + 1, 3):
                c[k] = 0
            num = ".".join(str(x) for x in c[:level + 1])
            self.label_in(ln[end:], num)
        self.emit(lambda: para(self.doc.run((num + "\u2003") if num else "") + self.doc.inline(title), f"Heading{level + 1}"))

    def paragraph(self, text, lead="", style=None):
        m = re.match(r"\\paragraph\{", text)
        if m:
            head, end = group(text, m.end() - 1)
            rest = text[end:]
            self.emit(lambda: para(self.doc.inline(head, b=True) + self.doc.run(" ") + self.doc.inline(rest.strip()), style))
            return
        self.emit(lambda: para(lead + self.doc.inline(text), style))

    def display(self, math, number):
        math = math.strip()
        if number is None:
            self.emit(lambda: f'<w:p><w:pPr><w:pStyle w:val="Equation"/></w:pPr><m:oMathPara>{omml(math)}</m:oMathPara></w:p>')
            return
        w = [700, TEXT_W - 1400, 700]

        def cell(width, inner, jc):
            return (f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>'
                    f'<w:p><w:pPr><w:pStyle w:val="Equation"/><w:jc w:val="{jc}"/></w:pPr>{inner}</w:p></w:tc>')

        self.emit(lambda: (
            f'<w:tbl><w:tblPr><w:tblW w:w="{TEXT_W}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>'
            f'<w:tblGrid>{"".join(f"<w:gridCol w:w=\"{x}\"/>" for x in w)}</w:tblGrid><w:tr>'
            + cell(w[0], "", "left") + cell(w[1], f"<m:oMathPara>{omml(math)}</m:oMathPara>", "center")
            + cell(w[2], self.doc.run(f"({number})"), "right") + "</w:tr></w:tbl>"))

    def env(self, env, text):
        if env == "equation":
            self.counters["eq"] += 1
            n = self.counters["eq"]
            self.display(self.label_in(text, n), n)
        elif env in THM:
            self.counters[env] += 1
            n = self.counters[env]
            name = ""
            m = re.match(r"\s*\[", text)
            if m:
                depth, j = 0, m.end() - 1
                while True:
                    depth += {"[": 1, "]": -1}.get(text[j], 0)
                    if depth == 0:
                        break
                    j += 1
                name, text = text[m.end():j], text[j + 1:]
            text = self.label_in(text, n)
            italic = env in ("example", "remark")
            head = f"{THM[env]} {n}" + ("" if name else ".")

            def lead(name=name, head=head, italic=italic):
                x = self.doc.run(head, b=not italic, i=italic)
                if name:
                    x += self.doc.run(" (") + self.doc.inline(name) + self.doc.run("). ")
                else:
                    x += self.doc.run(" ")
                return x
            self.with_lead(text, lead)
        elif env == "proof":
            self.with_lead(text.rstrip() + " $\\square$", lambda: self.doc.run("Proof. ", i=True))
        elif env in ("itemize", "enumerate"):
            items = [x.strip() for x in re.split(r"\\item\b", text)[1:]]
            if env == "enumerate":
                self.nums += 1
                num = self.nums
            else:
                num = 1
            for it in items:
                self.emit(lambda it=it, num=num: para(self.doc.inline(it), "ListParagraph",
                                                    f'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="{num}"/></w:numPr>'))
        elif env == "table":
            self.table(text)
        elif env == "figure":
            self.figure(text)
        else:
            raise ValueError("unsupported environment " + env)

    def with_lead(self, text, lead):
        """Blocks of a theorem / proof, the first paragraph starting with the bold head."""
        start = len(self.body)
        self.blocks(text.split("\n"))
        if len(self.body) == start:
            self.emit(lambda: para(lead()))
            return
        first = self.body[start]

        def merged():
            x = first()
            if x.startswith("<w:p>") and "<w:pStyle" not in x[:60]:
                return "<w:p>" + lead() + x[5:]
            return para(lead()) + x
        self.body[start] = merged

    def caption(self, text, kind):
        m = re.search(r"\\caption\s*(?=\{)", text)
        cap, end = group(text, m.end())
        self.counters[kind] += 1
        n = self.counters[kind]
        self.label_in(text, n)
        word = "Table" if kind == "table" else "Fig."
        return lambda: para(self.doc.run(f"{word} {n}. ", b=True) + self.doc.inline(cap), "Caption")

    def table(self, text):
        cap = self.caption(text, "table")
        m = re.search(r"\\begin\{tabular\}\s*(?=\{)", text)
        spec, start = group(text, m.end())
        inner = text[start:text.index("\\end{tabular}")]
        spec = re.sub(r"\{[^{}]*\}", "", spec)
        ncol = len(re.findall(r"[lcrpX]", spec))
        aligns = re.findall(r"[lcrpX]", spec)
        inner = re.sub(r"\\(toprule|bottomrule|hline)", "", inner)
        rows, header_rows = [], 0
        for chunk in inner.split("\\midrule"):
            for row in re.split(r"\\\\", chunk):
                if row.strip():
                    cells = [c.strip() for c in re.split(r"(?<!\\)&", row)]
                    if len(cells) != ncol:
                        raise ValueError(f"table row has {len(cells)} cells, expected {ncol}: {row.strip()[:80]}")
                    rows.append(cells)
            if header_rows == 0:
                header_rows = len(rows)
        if "\\midrule" not in inner:
            header_rows = 0
        plain = lambda c: len(re.sub(r"\\[A-Za-z]+|[{}$\\]", "", c))
        weight = [max(6, min(46, max(plain(r[k]) for r in rows))) for k in range(ncol)]
        widths = [int(TEXT_W * x / sum(weight)) for x in weight]
        widths[-1] = TEXT_W - sum(widths[:-1])

        def build():
            out = [f'<w:tbl><w:tblPr><w:tblW w:w="{TEXT_W}" w:type="dxa"/><w:tblBorders>'
                   '<w:top w:val="single" w:sz="8" w:space="0" w:color="000000"/>'
                   '<w:bottom w:val="single" w:sz="8" w:space="0" w:color="000000"/></w:tblBorders>'
                   '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>'
                   f'<w:tblGrid>{"".join(f"<w:gridCol w:w=\"{x}\"/>" for x in widths)}</w:tblGrid>']
            for r, cells in enumerate(rows):
                head = r < header_rows
                out.append("<w:tr>" + ('<w:trPr><w:tblHeader/></w:trPr>' if head else ""))
                for k, c in enumerate(cells):
                    border = ('<w:tcBorders><w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tcBorders>'
                              if r == header_rows - 1 else "")
                    jc = {"r": "right", "c": "center"}.get(aligns[k], "left")
                    out.append(f'<w:tc><w:tcPr><w:tcW w:w="{widths[k]}" w:type="dxa"/>{border}</w:tcPr>'
                               f'<w:p><w:pPr><w:pStyle w:val="TableText"/><w:jc w:val="{jc}"/></w:pPr>{self.doc.inline(c, b=head)}</w:p></w:tc>')
                out.append("</w:tr>")
            out.append("</w:tbl>")
            return cap() + "".join(out) + para("", "TableText")
        self.emit(build)

    def figure(self, text):
        cap = self.caption(text, "figure")
        m = re.search(r"\\includegraphics\s*(\[[^\]]*\])?\s*(?=\{)", text)
        name, _ = group(text, m.end())
        frac = 1.0
        fm = re.search(r"width=([0-9.]*)\\(textwidth|linewidth)", m.group(1) or "")
        if fm:
            frac = float(fm.group(1) or 1)
        data = open(os.path.join(self.dir, name), "rb").read()
        if data[:8] != b"\x89PNG\r\n\x1a\n":
            raise ValueError(f"{name}: figures must be PNG files")
        pw, ph = struct.unpack(">II", data[16:24])
        rid = f"rIdImg{len(self.media) + 1}"
        media = f"image{len(self.media) + 1}.png"
        self.media.append((media, data, rid))
        cx = int(TEXT_W * EMU * frac)
        cy = int(cx * ph / pw)
        n = len(self.media)
        drawing = (
            f'<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/>'
            f'<wp:docPr id="{n}" name="Figure {n}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<pic:nvPicPr><pic:cNvPr id="{n}" name="{media}"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>'
            '</wp:inline></w:drawing></w:r>')
        self.emit(lambda: para(drawing, "Figure") + cap())

    # -- writing
    def write(self, out):
        self.parse()
        d = self.doc
        parts = [para(d.inline(self.title), "Title")]
        if self.author:
            parts.append(para(d.inline(self.author.replace("\\and", ", ")), "Author"))
        if self.institute:
            parts.append(para(d.inline(self.institute.replace("\\and", "; ")), "Author"))
        if self.abstract:
            parts.append(para(d.run("Abstract. ", b=True) + d.inline(self.abstract), "Abstract"))
        if self.keywords:
            kw = " · ".join(x.strip() for x in self.keywords.split("\\and"))
            parts.append(para(d.run("Keywords: ", b=True) + d.inline(kw), "Abstract"))
        parts += [fn() for fn in self.body]
        if self.bib:
            parts.append(para(d.run("References"), "Heading1"))
            self.nums += 1
            for entry in self.bib:
                parts.append(para(d.inline(entry), "Reference", f'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="{self.nums}"/></w:numPr>'))
        sect = ('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" '
                'w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>')
        ns = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
              'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" '
              'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
              'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"')
        document = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {ns}><w:body>{"".join(parts)}{sect}</w:body></w:document>'
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", CONTENT_TYPES)
            z.writestr("_rels/.rels", RELS)
            z.writestr("word/document.xml", document)
            z.writestr("word/styles.xml", STYLES)
            z.writestr("word/numbering.xml", numbering(self.nums))
            rels = [('rId1', 'styles', 'styles.xml'), ('rId2', 'numbering', 'numbering.xml')]
            rels += [(rid, 'image', 'media/' + name) for name, _, rid in self.media]
            z.writestr("word/_rels/document.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                       '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                       + "".join(f'<Relationship Id="{a}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{b}" Target="{c}"/>' for a, b, c in rels)
                       + "</Relationships>")
            for name, data, _ in self.media:
                z.writestr("word/media/" + name, data)
        return len(parts)


CONTENT_TYPES = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                 '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                 '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
                 '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                 '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
                 '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
                 '</Types>')
RELS = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '</Relationships>')


def style(sid, name, ppr="", rpr="", based="Normal", nxt="Normal", default=False):
    return (f'<w:style w:type="paragraph" {"w:default=\"1\" " if default else ""}w:styleId="{sid}"><w:name w:val="{name}"/>'
            + (f'<w:basedOn w:val="{based}"/>' if not default else "") + f'<w:next w:val="{nxt}"/><w:qFormat/>'
            + f"<w:pPr>{ppr}</w:pPr><w:rPr>{rpr}</w:rPr></w:style>")


FONT = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/>'
STYLES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    f'<w:docDefaults><w:rPrDefault><w:rPr>{FONT}<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>'
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + style("Normal", "Normal", '<w:jc w:val="both"/>', default=True)
    + style("Title", "Title", '<w:spacing w:before="0" w:after="200"/><w:jc w:val="center"/>', '<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/>')
    + style("Author", "Author", '<w:spacing w:after="80"/><w:jc w:val="center"/>', '<w:sz w:val="21"/>')
    + style("Abstract", "Abstract", '<w:spacing w:before="160" w:after="120"/><w:ind w:left="567" w:right="567"/><w:jc w:val="both"/>', '<w:sz w:val="20"/>')
    + style("Heading1", "heading 1", '<w:keepNext/><w:spacing w:before="320" w:after="140"/><w:jc w:val="left"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="26"/><w:szCs w:val="26"/>')
    + style("Heading2", "heading 2", '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:jc w:val="left"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="23"/><w:szCs w:val="23"/>')
    + style("Heading3", "heading 3", '<w:keepNext/><w:spacing w:before="200" w:after="100"/><w:jc w:val="left"/><w:outlineLvl w:val="2"/>', '<w:b/><w:i/><w:sz w:val="22"/>')
    + style("ListParagraph", "List Paragraph", '<w:spacing w:after="60"/><w:ind w:left="567" w:hanging="283"/>')
    + style("Caption", "caption", '<w:keepNext/><w:spacing w:before="160" w:after="100"/><w:jc w:val="center"/>', '<w:sz w:val="20"/>')
    + style("Figure", "Figure", '<w:keepNext/><w:spacing w:before="200" w:after="60"/><w:jc w:val="center"/>')
    + style("Equation", "Equation", '<w:spacing w:before="60" w:after="60"/><w:jc w:val="center"/>')
    + style("TableText", "Table Text", '<w:spacing w:before="30" w:after="30" w:line="240" w:lineRule="auto"/><w:jc w:val="left"/>', '<w:sz w:val="19"/><w:szCs w:val="19"/>')
    + style("Reference", "Reference", '<w:spacing w:after="50" w:line="240" w:lineRule="auto"/><w:ind w:left="425" w:hanging="425"/><w:jc w:val="both"/>', '<w:sz w:val="19"/><w:szCs w:val="19"/>')
    + "</w:styles>")


def numbering(count):
    head = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/>'
            '<w:numFmt w:val="bullet"/><w:lvlText w:val="–"/><w:lvlJc w:val="left"/>'
            '<w:pPr><w:ind w:left="567" w:hanging="283"/></w:pPr></w:lvl></w:abstractNum>'
            '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/>'
            '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>'
            '<w:pPr><w:ind w:left="567" w:hanging="340"/></w:pPr></w:lvl></w:abstractNum>'
            '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>')
    nums = "".join(f'<w:num w:numId="{n}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>'
                   for n in range(2, count + 1))
    return head + nums + "</w:numbering>"


if __name__ == "__main__":
    src = sys.argv[1]
    dst = os.path.splitext(src)[0] + ".docx"
    conv = Converter(src)
    n = conv.write(dst)
    words = len(re.findall(r"[A-Za-z]{2,}", re.sub(r"\\[A-Za-z]+", " ", conv.src.split("\\begin{document}")[1])))
    print(f"wrote {dst}: {n} blocks, {len(conv.bib)} references, about {words} words, counters {conv.counters}")
