"""Fetch series games from IGDB into data/raw.json."""

import argparse
import json
from pathlib import Path

from igdb import IGDB, ROOT

FIELDS = [
    "name", "slug", "url", "summary", "first_release_date",
    "game_type.type",
    "cover.image_id",
    "platforms.name", "platforms.abbreviation",
    "release_dates.date", "release_dates.human",
    "release_dates.platform.name", "release_dates.platform.abbreviation",
    "release_dates.release_region.region",
    "remakes", "remasters", "ports", "expanded_games", "expansions", "standalone_expansions",
    "parent_game", "version_parent", "version_title",
    "collections", "franchise", "franchises",
]
RELATED_FIELDS = [
    "remakes", "remasters", "ports", "expanded_games", "expansions", "standalone_expansions",
    "parent_game", "version_parent",
]
# fetch only derivatives: parent_game pulls in unrelated games for which FF content is only DLC
DERIVED_FIELDS = ["remakes", "remasters", "ports", "expanded_games", "expansions", "standalone_expansions"]
CHUNK = 200


def ids_list(ids) -> str:
    return ",".join(str(i) for i in ids)


def derived_ids(game: dict) -> set[int]:
    out: set[int] = set()
    for field in DERIVED_FIELDS:
        value = game.get(field)
        if isinstance(value, int):
            out.add(value)
        elif isinstance(value, list):
            out.update(v for v in value if isinstance(v, int))
    return out


def normalize(game: dict) -> dict:
    """Stable order of nested lists so raw.json diffs stay clean."""
    for field in ("collections", "franchises", *RELATED_FIELDS):
        if isinstance(game.get(field), list):
            game[field] = sorted(game[field])
    if "platforms" in game:
        game["platforms"] = sorted(game["platforms"], key=lambda p: p["id"])
    if "release_dates" in game:
        game["release_dates"] = sorted(
            game["release_dates"],
            key=lambda r: (r.get("date") or 0, (r.get("platform") or {}).get("id", 0), r["id"]),
        )
    return game


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / "config.json")
    parser.add_argument("--out", type=Path, default=ROOT / "data" / "raw.json")
    args = parser.parse_args()

    config = json.loads(args.config.read_text(encoding="utf-8"))
    conditions = []
    if config.get("collections"):
        conditions.append(f"collections = ({ids_list(config['collections'])})")
    if config.get("franchises"):
        ids = ids_list(config["franchises"])
        conditions.append(f"franchises = ({ids})")
        conditions.append(f"franchise = ({ids})")
    if config.get("include_games"):
        conditions.append(f"id = ({ids_list(config['include_games'])})")
    if not conditions:
        raise SystemExit("config.json: fill in collections / franchises (ids are looked up by scripts/find_ids.py)")

    api = IGDB()
    fields = ", ".join(FIELDS)
    print("Loading series games...")
    games = {
        g["id"]: g
        for g in api.query_all("games", f"fields {fields}; where {' | '.join(conditions)}; sort id asc;")
    }
    print(f"  found: {len(games)}")

    for depth in range(config.get("related_depth", 2)):
        missing = set().union(*(derived_ids(g) for g in games.values())) - games.keys()
        if not missing:
            break
        print(f"Fetching related games (level {depth + 1}): {len(missing)}")
        ordered = sorted(missing)
        for i in range(0, len(ordered), CHUNK):
            chunk = ordered[i : i + CHUNK]
            for g in api.query("games", f"fields {fields}; where id = ({ids_list(chunk)}); limit {CHUNK};"):
                games[g["id"]] = g

    result = {"games": [normalize(games[i]) for i in sorted(games)]}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Saved {len(games)} games to {args.out.relative_to(ROOT) if args.out.is_relative_to(ROOT) else args.out}")


if __name__ == "__main__":
    main()
