"""Validate CueDeck's note types with Anki's own engine (never the user's collection).

Imports test-results/qa/templates/sample.apkg (written by make-sample-apkg.mjs) into a temporary
collection, re-saves every CueDeck note type (Anki validates templates on save), renders every
card's question and answer, and checks: no template errors, no leftover "{{", every non-empty
field shows up. Writes each side as an HTML page (light and nightMode) for screenshots:
test-results/qa/templates/anki-*.html

    node tests/anki/make-sample-apkg.mjs
    uv run --python 3.12 --with anki python3 tests/anki/check_templates.py
"""
import html as htmlmod
import os
import re
import shutil
import sys
import tempfile

from anki.collection import Collection, ImportAnkiPackageRequest, ImportAnkiPackageOptions

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "test-results", "qa", "templates")
APKG = os.path.join(OUT, "sample.apkg")

PAGE = """<!doctype html>
<html class="{html_class}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>html {{ -webkit-text-size-adjust: 100%; }} body {{ margin: 0; padding: 22px 18px 30px; overflow-wrap: break-word; }}
html.cd-night {{ background: #17181b; }} img {{ max-width: 100%; max-height: 95vh; }}</style>
{css}
</head>
<body class="{body_class}"><div id="qa">{content}</div></body></html>
"""


def plain(s: str) -> str:
    s = re.sub(r"<[^>]+>", " ", s)
    s = re.sub(r"\[sound:[^\]]*\]", " ", s)
    s = re.sub(r"\{\{c\d+::(.*?)(?:::[^}]*)?\}\}", r"\1", s)
    return re.sub(r"\s+", " ", htmlmod.unescape(s)).strip()


def main() -> int:
    if not os.path.exists(APKG):
        print("missing", APKG, "- run node tests/anki/make-sample-apkg.mjs first")
        return 2
    problems = []
    tmp = tempfile.mkdtemp(prefix="cuedeck-anki-")
    col = Collection(os.path.join(tmp, "collection.anki2"))
    try:
        col.import_anki_package(ImportAnkiPackageRequest(package_path=APKG, options=ImportAnkiPackageOptions(with_scheduling=False)))
        cuedeck = [nt for nt in col.models.all() if nt["name"].startswith("CueDeck")]
        names = sorted(nt["name"] for nt in cuedeck)
        if names != ["CueDeck Basic", "CueDeck Both Ways", "CueDeck Cloze"]:
            problems.append(f"note types after import: {names}")
        for nt in cuedeck:
            try:
                col.models.update_dict(nt)  # Anki checks the templates here
            except Exception as e:  # noqa: BLE001
                problems.append(f"{nt['name']}: Anki rejected the templates: {e}")
            if nt["name"] == "CueDeck Cloze":
                for t in nt["tmpls"]:
                    for side in ("qfmt", "afmt"):
                        if "{{cloze:Text}}" not in t[side]:
                            problems.append(f"cloze {side} lacks {{{{cloze:Text}}}}")

        media_dir = col.media.dir()
        for f in os.listdir(media_dir):
            shutil.copy(os.path.join(media_dir, f), os.path.join(OUT, f))

        count = 0
        for cid in sorted(col.find_cards("")):
            card = col.get_card(cid)
            note = card.note()
            nt = note.note_type()
            q, a = card.question(), card.answer()
            label = f"{nt['name']} card {card.ord + 1} ({plain(note.fields[0])[:40]})"
            for side, h in (("question", q), ("answer", a)):
                if "{{" in h:
                    problems.append(f"{label}: '{{{{' left in the {side}")
                if re.search(r"has a problem|template error|unknown field|Error in", h, re.I):
                    problems.append(f"{label}: template error in the {side}: {plain(h)[:200]}")
            both = plain(q + " " + a)
            for name, value in zip([f["name"] for f in nt["flds"]], note.fields):
                if not value.strip():
                    continue
                if name == "Media":
                    needle = re.search(r'src="([^"]+)"', value)
                    ok = needle and needle.group(1) in a
                elif name == "Clip":
                    ok = value in q and value in a
                elif name == "Source":
                    ok = plain(value)[:20] in plain(a)
                elif name == "Hint":
                    ok = plain(value) in plain(q) or nt["name"] == "CueDeck Both Ways" and card.ord == 1
                else:
                    ok = plain(value)[:24] in both
                if not ok:
                    problems.append(f"{label}: field {name} doesn't show up")
            out = card.render_output()
            css = f"<style>{out.css}</style>"
            n = card.ord + 1
            slug = f"anki-{nt['id'] % 1000}-{note.id % 100000}-{card.ord}"
            for night in (False, True):
                for side, h in (("front", q), ("back", a)):
                    page = PAGE.format(
                        html_class="cd-night" if night else "",
                        title=f"{label} {side}",
                        css=css,
                        body_class=f"card card{n}" + (" nightMode night_mode" if night else ""),
                        content=h,
                    )
                    with open(os.path.join(OUT, f"{slug}-{side}{'-night' if night else ''}.html"), "w", encoding="utf-8") as fh:
                        fh.write(page)
            count += 1
        print(f"rendered {count} cards from {len(col.find_notes(''))} notes with Anki's engine")
        if count < 8:
            problems.append(f"expected at least 8 cards, got {count}")
    finally:
        col.close()
        shutil.rmtree(tmp, ignore_errors=True)
    if problems:
        print("PROBLEMS:")
        for p in problems:
            print(" -", p)
        return 1
    print("OK: no template errors, no '{{', every field shows up")
    return 0


if __name__ == "__main__":
    sys.exit(main())
