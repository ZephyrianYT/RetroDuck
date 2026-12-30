#!/usr/bin/env python3
"""Builds public/coop-directory.json from Co-op Anything's directory of co-op projects.

  python -I scripts/update_coop_directory.py              newest commit of cranebeaker/coop-anything
  python -I scripts/update_coop_directory.py --commit SHA a specific commit

Source: https://github.com/cranebeaker/coop-anything (MIT License, (c) its contributors), data/directory.yaml:
one entry per co-op project for one game (mod, decomp port, fork, emulator netplay...), with status, QA level,
players and networking, every claim backed by a source (data/SCHEMA.md). Only data/directory.yaml is read, into
memory (nothing from the repository is saved or run). The host page shows the projects for the picked library game:
  {"source": {...}, "games": {"<match key>": {"g": "Game", "p": [{"n", "url", "kind", "status", "qa", "players",
   "net", "os", "last"}]}}}
Left out: gaps (no project found), entries without an http(s) link, and "(multiple)" emulator netplay entries
(RetroDuck covers those itself). The match key is the same normalisation as matchKey() in public/app.js.
Standard library only.
"""
import argparse
import json
import re
import sys
import unicodedata
import urllib.request
from pathlib import Path

REPO = "cranebeaker/coop-anything"
OUT = Path(__file__).resolve().parent.parent / "public" / "coop-directory.json"
UA = {"User-Agent": "retroduck-update-coop-directory"}
KEEP = ("game", "project", "url", "kind", "status", "qa", "players", "networking", "open_source", "last_activity")
KINDS = {"mod", "fork", "decomp-port", "official", "emulator-netplay", "framework"}
STATUS = {"playable", "partial", "alpha", "prototype", "abandoned", "official"}
QA = {"none", "community-reports", "automated", "verified-playthrough"}
NET = {"direct-ip", "vpn-needed", "steam-relay", "dedicated-server", "hosted-relay", "lan", "unknown", "local"}


def match_key(name):
    """Same as matchKey() in public/app.js (and scripts/update_randomizers.py)."""
    s = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
    s = re.sub(r",\s*the\b", " ", s).replace("&", " and ")
    s = re.sub(r"^\s*the\s+", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    return re.sub(r"\s+version$", "", s)


def get(url, limit=8_000_000):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read(limit)


def scalar(v):
    """A plain, 'single' or "double" quoted YAML scalar (the directory uses only these for top-level fields)."""
    v = v.strip()
    if v[:1] == "'" and v.endswith("'") and len(v) >= 2:
        return v[1:-1].replace("''", "'")
    if v[:1] == '"' and v.endswith('"') and len(v) >= 2:
        return json.loads(v) if "\\" in v else v[1:-1]
    return re.sub(r"\s+#.*$", "", v)


def entries(text):
    """Top-level fields of each '- game:' entry. Nested blocks (coop_scope, sources, lists) are skipped."""
    out, cur = [], None
    for line in text.splitlines():
        m = re.match(r"^- game:\s*(.*)$", line)
        if m:
            cur = {"game": scalar(m.group(1))}
            out.append(cur)
            continue
        m = re.match(r"^  ([a-z_]+):\s*(.*)$", line)
        if cur is not None and m and m.group(1) in KEEP and m.group(2) and not m.group(2).startswith(("|", ">")):
            cur[m.group(1)] = scalar(m.group(2))
    return out


def clean(s, n):
    return re.sub(r"[\x00-\x1f<>]", "", str(s or "")).strip()[:n]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--commit", default="")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    sha = a.commit or json.loads(get(f"https://api.github.com/repos/{REPO}/commits/main", 2_000_000))["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise SystemExit("bad commit")
    text = get(f"https://raw.githubusercontent.com/{REPO}/{sha}/data/directory.yaml").decode("utf-8", "replace")
    games, total, kept = {}, 0, 0
    for e in entries(text):
        total += 1
        url = e.get("url", "")
        if e.get("kind") not in KINDS or not re.fullmatch(r"https?://[^\s\"'<>]{4,400}", url) or e["game"].startswith("("):
            continue
        key = match_key(e["game"])
        if not key:
            continue
        p = {"n": clean(e.get("project"), 80) or "Co-op project", "url": url, "kind": e["kind"],
             "status": e.get("status") if e.get("status") in STATUS else "unknown",
             "qa": e.get("qa") if e.get("qa") in QA else "none",
             "players": clean(e.get("players"), 12), "net": e.get("networking") if e.get("networking") in NET else "unknown",
             "os": str(e.get("open_source", "")).lower() in ("yes", "true"), "last": clean(e.get("last_activity"), 7)}
        g = games.setdefault(key, {"g": clean(e["game"], 80), "p": []})
        g["p"].append(p)
        kept += 1
    order = {"official": 0, "playable": 1, "partial": 2, "alpha": 3, "prototype": 4, "unknown": 5, "abandoned": 6}
    for g in games.values():
        g["p"].sort(key=lambda p: (order.get(p["status"], 5), p["n"].lower()))
    out = {"source": {"repo": f"https://github.com/{REPO}", "commit": sha, "license": "MIT", "site": "https://coopanything.app",
                      "file": "data/directory.yaml", "entries": total, "kept": kept, "games": len(games)},
           "games": dict(sorted(games.items()))}
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{OUT.name}: {kept} projects for {len(games)} games (of {total} entries), commit {sha[:10]}")


if __name__ == "__main__":
    main()
