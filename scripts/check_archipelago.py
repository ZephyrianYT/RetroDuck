"""Compare public/archipelago.json with Archipelago's official game list (https://archipelago.gg/games).

    python -I scripts/check_archipelago.py

Prints games in our table that the site no longer lists (remove them) and games the site added (map the console
ones by hand: RetroDuck console id + library title keys, normalised like matchKey() in public/app.js).
Reads the page into memory only; nothing is downloaded to disk. Standard library only.
"""
import html
import json
import re
import sys
import urllib.request
from pathlib import Path

URL = "https://archipelago.gg/games"
TABLE = Path(__file__).resolve().parents[1] / "public" / "archipelago.json"


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    req = urllib.request.Request(URL, headers={"User-Agent": "RetroDuck archipelago check"})
    with urllib.request.urlopen(req, timeout=30) as r:
        page = r.read(2_000_000).decode("utf-8", "replace")
    site = {html.unescape(x) for x in re.findall(r'<details data-game="([^"]+)"', page)}
    if not site:
        print("Couldn't read the game list (the page layout changed?).")
        return 2
    table = json.loads(TABLE.read_text(encoding="utf-8"))
    ours = {g["ap"] for g in table["games"]}
    gone = sorted(ours - site)
    new = sorted(site - ours)
    print(f"Archipelago lists {len(site)} games; our console table has {len(ours)}.")
    print("Gone from the site (remove):", ", ".join(gone) or "none")
    known = table["source"].get("official_games", 0)
    print(f"Not in our table ({len(new)}; PC games are left out on purpose, check only the console ones):")
    for g in new:
        print("  -", g)
    if len(site) != known:
        print(f"The site's count changed ({known} -> {len(site)}): update source.official_games and source.checked.")
    return 1 if gone else 0


if __name__ == "__main__":
    raise SystemExit(main())
