#!/usr/bin/env python3
"""Builds index.html: inlines src/core.js into src/page.html.

Usage: python3 build.py [--extra file.js ...] [-o index.html]
--extra inserts additional scripts (e.g. an adapter for an embedding host).
"""
import argparse
from pathlib import Path

root = Path(__file__).resolve().parent
ap = argparse.ArgumentParser()
ap.add_argument("--extra", action="append", default=[])
ap.add_argument("-o", "--output", default=str(root / "index.html"))
args = ap.parse_args()

page = (root / "src" / "page.html").read_text(encoding="utf-8")
core = (root / "src" / "core.js").read_text(encoding="utf-8")
extra = "".join(
    "<script>\n" + Path(f).read_text(encoding="utf-8").replace("</script", "<\\/script") + "</script>\n"
    for f in args.extra
)
assert "/*CORE*/" in page and "<!--EXTRA-->" in page
out = page.replace("/*CORE*/", core.replace("</script", "<\\/script")).replace("<!--EXTRA-->", extra)
Path(args.output).write_text(out, encoding="utf-8")
print("geschrieben:", args.output)
