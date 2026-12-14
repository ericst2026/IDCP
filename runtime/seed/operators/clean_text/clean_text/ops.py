"""clean_text: Normalise text: Unicode form, whitespace, control characters, case."""

from __future__ import annotations
import re
import unicodedata
from flowsdk import Operator, param


class CleanText(Operator):
    name = "clean_text"
    version = "1.0.0"
    category = "text"
    description = "Normalise text: Unicode form, whitespace, control characters, case."
    input_kind = "text"
    output_ext = ".txt"
    params = {
        "unicode_form": param("NFKC", description="Unicode normalisation (empty: none)", enum=["NFKC", "NFC", ""]),
        "collapse_spaces": param(True, description="Runs of spaces and tabs become one space"),
        "max_blank_lines": param(1, description="Keep at most this many blank lines in a row (-1: keep all)"),
        "strip_control": param(True, description="Remove control characters"),
        "lowercase": param(False, description="Lower-case everything"),
        "ext": param(".txt", description="Output extension"),
    }

    def __init__(self, **values):
        super().__init__(**values)
        self.output_ext = self.p["ext"] or ".txt"

    def process(self, text, ctx):
        if self.p["unicode_form"]:
            text = unicodedata.normalize(self.p["unicode_form"], text)
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        if self.p["strip_control"]:
            text = "".join(ch for ch in text if ch in "\n\t" or unicodedata.category(ch) != "Cc")
        if self.p["collapse_spaces"]:
            text = "\n".join(re.sub(r"[ \t ]+", " ", line).strip() for line in text.split("\n"))
        keep = int(self.p["max_blank_lines"])
        if keep >= 0:
            text = re.sub(r"\n{%d,}" % (keep + 2), "\n" * (keep + 1), text)
        if self.p["lowercase"]:
            text = text.lower()
        return text.strip() + "\n"
