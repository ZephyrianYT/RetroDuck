#!/usr/bin/env python3
"""Builds public/randomizers.json from The BIG List of Video Game Randomizers.

  python scripts/update_randomizers.py              newest commit of video-game-randomizers/rando-list
  python scripts/update_randomizers.py --commit SHA  a specific commit

Source: https://github.com/video-game-randomizers/rando-list (MIT License, (c) its contributors), the data behind
https://randomizers.debigare.com. Each src/series/*.yml file lists a series' games and its randomizers (link, open
source or not, multiworld support). The repository is read as a zip in memory (nothing from it is saved or run); only
the fields below go into the JSON the host page reads when a library game is picked:
  {"source": {...}, "games": {"<match key>": {"g": "Game name", "r": [{"id", "url", "mw", "os", "ai"}]}}}
Obsolete randomizers are left out. The match key is the same normalisation the page applies to library names.
"""
import argparse
import io
import json
import re
import sys
import unicodedata
import urllib.request
import zipfile
from pathlib import Path

REPO = "video-game-randomizers/rando-list"
OUT = Path(__file__).resolve().parent.parent / "public" / "randomizers.json"
UA = {"User-Agent": "retro-hub-update-randomizers"}


# ------------------------------------------------------------------ a small YAML reader for these files
# The series files are machine-checked (src/schemata/series.schema.json) and use only: block mappings, block
# sequences ("- " items, including "- key: value" maps), plain / 'single' / "double" quoted scalars, inline lists
# ([] or [a, 'b']), {} and | / > block text. Anything else raises, so a format change is noticed, not misread.
class YamlError(ValueError):
    pass


def _scalar(s):
    s = s.strip()
    if s == "" or s == "~" or s == "null":
        return None
    if s.startswith("'"):
        if not s.endswith("'") or len(s) < 2:
            raise YamlError(f"unterminated quote: {s}")
        return s[1:-1].replace("''", "'")
    if s.startswith('"'):
        if not s.endswith('"') or len(s) < 2:
            raise YamlError(f"unterminated quote: {s}")
        return json.loads(s)
    if s == "[]":
        return []
    if s == "{}":
        return {}
    if s.startswith("["):
        if not s.endswith("]"):
            raise YamlError(f"multi-line inline list: {s}")
        items, cur, q = [], "", None
        for ch in s[1:-1]:
            if q:
                cur += ch
                if ch == q:
                    q = None
            elif ch in "'\"":
                q = ch
                cur += ch
            elif ch == ",":
                items.append(_scalar(cur))
                cur = ""
            else:
                cur += ch
        if cur.strip():
            items.append(_scalar(cur))
        return items
    if s in ("true", "false"):
        return s == "true"
    if s.startswith(("&", "*", "!", "{", "%", "@", "`")):
        raise YamlError(f"unsupported YAML: {s}")
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    return s


def _split_key(s):
    """'key: value' -> (key, value text) for plain or quoted keys; None when s is not a mapping entry."""
    if s.startswith(("'", '"')):
        q = s[0]
        i = 1
        while i < len(s):
            if s[i] == q:
                if q == "'" and i + 1 < len(s) and s[i + 1] == "'":
                    i += 2
                    continue
                break
            i += 2 if q == '"' and s[i] == "\\" else 1
        key, rest = _scalar(s[: i + 1]), s[i + 1:]
        if not rest.startswith(":"):
            return None
        return key, rest[1:]
    m = re.match(r"^([^\s:#'\"][^:#]*?):(\s|$)", s)
    if not m:
        return None
    return m.group(1), s[m.end() - (1 if m.group(2) else 0):]


def parse_yaml(text):
    lines = []
    for raw in text.replace("\t", "    ").splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            lines.append(None)
            continue
        lines.append((len(raw) - len(raw.lstrip(" ")), raw.strip(), raw))
    pos = 0

    def skip():
        nonlocal pos
        while pos < len(lines) and lines[pos] is None:
            pos += 1

    def block_text(indent, style):
        nonlocal pos
        out = []
        while pos < len(lines) and (lines[pos] is None or lines[pos][0] > indent):
            out.append("" if lines[pos] is None else lines[pos][2][indent + 2:] if len(lines[pos][2]) > indent + 2 else lines[pos][1])
            pos += 1
        return ("\n" if style.startswith("|") else " ").join(out).strip()

    def value_after(rest, indent):
        nonlocal pos
        rest = rest.strip()
        if rest.startswith(("|", ">")):
            return block_text(indent, rest)
        if rest.startswith(("'", '"')):
            # A quoted text may go on over the next lines (folded: line breaks become spaces, blank lines newlines).
            text = rest
            while True:
                try:
                    return _scalar(text)
                except YamlError as e:
                    if "unterminated" not in str(e) or pos >= len(lines):
                        raise
                text += "\n" if lines[pos] is None else " " + lines[pos][1]
                pos += 1
        if rest:
            return _scalar(rest)
        skip()
        if pos < len(lines) and lines[pos][0] > indent:
            return node(lines[pos][0])
        if pos < len(lines) and lines[pos][0] == indent and lines[pos][1].startswith("- "):
            return node(indent)                     # "key:" followed by a list at the same indent
        return None

    def node(indent):
        nonlocal pos
        skip()
        if pos >= len(lines):
            return None
        if lines[pos][1].startswith("- ") or lines[pos][1] == "-":
            seq = []
            while True:
                skip()
                if pos >= len(lines) or lines[pos][0] != indent or not (lines[pos][1].startswith("- ") or lines[pos][1] == "-"):
                    return seq
                ind, s, _ = lines[pos]
                item = s[2:].strip()
                kv = _split_key(item) if item else None
                if kv:                               # "- key: value" starts a mapping at the key's column ("-   games:")
                    sub = ind + 1 + (len(s) - 1 - len(s[1:].lstrip(" ")))
                    lines[pos] = (sub, item, " " * sub + item)
                    seq.append(node(sub))
                elif item:
                    pos += 1
                    seq.append(_scalar(item))
                else:
                    pos += 1
                    seq.append(node(lines[pos][0]) if pos < len(lines) and lines[pos] else None)
        out = {}
        while True:
            skip()
            if pos >= len(lines) or lines[pos][0] != indent:
                return out
            ind, s, _ = lines[pos]
            if s.startswith("- "):
                return out
            kv = _split_key(s)
            if not kv:
                raise YamlError(f"line {pos + 1}: can't read {s!r}")
            pos += 1
            out[kv[0]] = value_after(kv[1], indent)

    data = node(0)
    skip()
    if pos < len(lines):
        raise YamlError(f"line {pos + 1}: unexpected {lines[pos][1]!r}")
    return data


# ------------------------------------------------------------------ matching
def match_key(name):
    """Same as matchKey() in public/app.js: 'Legend of Zelda, The - A Link to the Past (USA)' and
    'The Legend of Zelda: A Link to the Past' both give 'legend of zelda a link to the past'."""
    s = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
    s = re.sub(r",\s*the\b", " ", s).replace("&", " and ")
    s = re.sub(r"^\s*the\s+", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    return re.sub(r"\s+version$", "", s)


def build(commit):
    url = f"https://codeload.github.com/{REPO}/zip/{commit}"
    data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()
    z = zipfile.ZipFile(io.BytesIO(data))
    names = sorted(n for n in z.namelist() if re.search(r"/src/series/[^/]+\.yml$", n))
    if not names:
        raise SystemExit("No src/series/*.yml in the download: did the repository layout change?")
    games, total, kept = {}, 0, 0
    for n in names:
        doc = parse_yaml(z.read(n).decode("utf-8"))
        if not isinstance(doc, dict):
            raise SystemExit(f"{n}: not a mapping")
        for r in doc.get("randomizers") or []:
            total += 1
            if not isinstance(r, dict) or not r.get("url") or not r.get("games"):
                raise SystemExit(f"{n}: a randomizer without url or games: {r!r}")
            if r.get("obsolete"):
                continue
            u = str(r["url"]).strip()
            if not re.match(r"^https?://", u):
                continue                             # only plain web links reach the page
            kept += 1
            entry = {"id": str(r.get("identifier") or "")[:80], "url": u[:500]}
            if r.get("multiworld"):
                entry["mw"] = str(r["multiworld"])[:40]
            if r.get("opensource"):
                entry["os"] = True
            if r.get("ai"):
                entry["ai"] = True
            for g in r["games"]:
                for alt in str(g).split("/") if "/" in str(g) else [str(g)]:
                    k = match_key(alt)
                    if not k:
                        continue
                    slot = games.setdefault(k, {"g": str(g), "r": []})
                    if not any(x["url"] == entry["url"] and x["id"] == entry["id"] for x in slot["r"]):
                        slot["r"].append(entry)
    return {"source": {"repo": f"https://github.com/{REPO}", "commit": commit, "license": "MIT",
                       "site": "https://randomizers.debigare.com", "files": len(names), "randomizers": total, "kept": kept},
            "games": dict(sorted(games.items()))}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--commit", help="commit SHA (default: newest on main)")
    a = ap.parse_args()
    commit = a.commit
    if not commit:
        req = urllib.request.Request(f"https://api.github.com/repos/{REPO}/commits/main", headers=UA)
        commit = json.load(urllib.request.urlopen(req, timeout=30))["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise SystemExit("--commit must be a full 40-character SHA.")
    out = build(commit)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    s = out["source"]
    print(f"{OUT.name}: {s['files']} series, {s['randomizers']} randomizers ({s['kept']} kept), {len(out['games'])} game names, commit {commit[:10]}")


if __name__ == "__main__":
    sys.exit(main())
