"""Look up IGDB collection and franchise ids by name to fill in config.json.

Example: python scripts/find_ids.py "Final Fantasy" "Dissidia" "Chocobo"
"""

import sys

from igdb import IGDB


def escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"')


def main() -> None:
    names = sys.argv[1:] or ["Final Fantasy"]
    api = IGDB()
    for endpoint in ("collections", "franchises"):
        print(f"\n== {endpoint} ==")
        seen = set()
        for name in names:
            rows = api.query(
                endpoint,
                f'fields id, name, slug, games; where name ~ *"{escape(name)}"*; sort id asc; limit 500;',
            )
            for row in rows:
                if row["id"] in seen:
                    continue
                seen.add(row["id"])
                print(f"{row['id']:>8}  {row['name']:<60} games: {len(row.get('games', []))}")


if __name__ == "__main__":
    main()
