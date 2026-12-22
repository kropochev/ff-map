"""Build data/games.json (nodes, edges, lanes) from data/raw.json and update data/changelog.json."""

import argparse
import json
import re
from datetime import date, datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# id → key for older responses where game_type arrives as a number
GAME_TYPE_IDS = {
    0: "main_game", 1: "dlc_addon", 2: "expansion", 3: "bundle", 4: "standalone_expansion",
    5: "mod", 6: "episode", 7: "season", 8: "remake", 9: "remaster", 10: "expanded_game",
    11: "port", 12: "fork", 13: "pack", 14: "update",
}
GAME_TYPE_ALIASES = {"dlc": "dlc_addon", "addon": "dlc_addon", "dlc_/_addon": "dlc_addon", "pack_/_addon": "pack"}

# original's field → edge type (from the original to the derivative)
RELATION_FIELDS = {
    "remakes": "remake",
    "remasters": "remaster",
    "ports": "port",
    "expanded_games": "expanded",
    "expansions": "expansion",
    "standalone_expansions": "standalone",
}
# derivative game type → edge type from parent_game
CHILD_EDGE_TYPE = {
    "remake": "remake",
    "remaster": "remaster",
    "port": "port",
    "expanded_game": "expanded",
    "expansion": "expansion",
    "standalone_expansion": "standalone",
    "dlc_addon": "expansion",
    "episode": "expansion",
    "season": "expansion",
    "pack": "expansion",
    "update": "expansion",
}
CHANGELOG_LIMIT = 500


def game_type(raw: dict) -> str:
    value = raw.get("game_type")
    if isinstance(value, dict):
        value = value.get("type", value.get("id"))
    if isinstance(value, int):
        return GAME_TYPE_IDS.get(value, "main_game")
    if isinstance(value, str):
        key = re.sub(r"\s+", "_", value.strip().lower())
        return GAME_TYPE_ALIASES.get(key, key)
    return "main_game"


def iso(ts) -> str | None:
    if not isinstance(ts, (int, float)):
        return None
    return datetime.fromtimestamp(ts, tz=timezone.utc).date().isoformat()


def platform_label(platform) -> str | None:
    if not isinstance(platform, dict):
        return None
    return platform.get("abbreviation") or platform.get("name")


def make_node(raw: dict) -> dict:
    releases = []
    for rel in raw.get("release_dates", []):
        region = rel.get("release_region")
        releases.append(
            {
                "platform": platform_label(rel.get("platform")) or "?",
                "region": (region or {}).get("region", "") if isinstance(region, dict) else "",
                "date": iso(rel.get("date")),
                "human": rel.get("human", ""),
            }
        )
    releases.sort(key=lambda r: (r["date"] or "9999", r["platform"], r["region"]))

    node_date = iso(raw.get("first_release_date"))
    if node_date is None:
        dated = [r["date"] for r in releases if r["date"]]
        node_date = min(dated) if dated else None

    platforms = sorted({label for p in raw.get("platforms", []) if (label := platform_label(p))})
    return {
        "id": raw["id"],
        "name": raw.get("name", f"#{raw['id']}"),
        "slug": raw.get("slug", ""),
        "type": game_type(raw),
        "mainline": False,
        "date": node_date,
        "cover": (raw.get("cover") or {}).get("image_id"),
        "platforms": platforms,
        "releases": releases,
        "summary": raw.get("summary", ""),
        "url": raw.get("url", ""),
        "editions": [],
    }


def id_set(items: list) -> set[int]:
    """List items: an id, or {"id": ..., "name": ...} (the name is only for readability)."""
    return {item["id"] if isinstance(item, dict) else item for item in items}


def build(raw_games: list[dict], config: dict, overrides: dict) -> dict:
    by_id = {g["id"]: g for g in raw_games}
    excluded = id_set(config.get("exclude_games", [])) | id_set(overrides.get("exclude", []))
    excluded_types = set(config.get("exclude_game_types", []))
    include_editions = config.get("include_editions", False)

    patches = overrides.get("patch", {})
    nodes: dict[int, dict] = {}
    editions: list[dict] = []
    for raw in raw_games:
        kind = patches.get(str(raw["id"]), {}).get("type") or game_type(raw)
        if raw["id"] in excluded or kind in excluded_types:
            continue
        if not include_editions and raw.get("version_parent") in by_id:
            editions.append(raw)
            continue
        nodes[raw["id"]] = make_node(raw)

    # editions (Deluxe, Collector's, and similar in IGDB terms) attach to the parent game
    for raw in editions:
        parent = nodes.get(raw["version_parent"])
        if parent:
            parent["editions"].append(
                {
                    "id": raw["id"],
                    "name": raw.get("version_title") or raw.get("name", ""),
                    "date": iso(raw.get("first_release_date")),
                    "url": raw.get("url", ""),
                }
            )
    for node in nodes.values():
        node["editions"].sort(key=lambda e: (e["date"] or "9999", e["name"]))

    mainline_re = re.compile(config["mainline_pattern"]) if config.get("mainline_pattern") else None
    mainline_ids = id_set(config.get("mainline_games", []))
    for node in nodes.values():
        node["mainline"] = node["id"] in mainline_ids or (
            node["type"] == "main_game" and bool(mainline_re and mainline_re.fullmatch(node["name"]))
        )

    lane_titles: dict[int, str] = {}
    for key, patch in patches.items():
        node = nodes.get(int(key))
        if not node:
            continue
        for field in ("name", "date", "type", "mainline", "cover", "platforms", "summary"):
            if field in patch:
                node[field] = patch[field]
        if "lane_title" in patch:
            lane_titles[node["id"]] = patch["lane_title"]

    # edges keyed by (from, to); on duplicates a more specific type replaces "related"
    edges: dict[tuple[int, int], dict] = {}

    def add_edge(src: int, dst: int, kind: str, manual: bool = False) -> None:
        if src == dst or src not in nodes or dst not in nodes:
            return
        key = (src, dst)
        if (dst, src) in edges and not manual:
            return
        current = edges.get(key)
        if current is None or manual or (current["type"] == "related" and kind != "related"):
            edges[key] = {"from": src, "to": dst, "type": kind, "manual": manual}

    for raw in raw_games:
        for field, kind in RELATION_FIELDS.items():
            for child in raw.get(field, []) or []:
                add_edge(raw["id"], child, kind)
    for raw in raw_games:
        parent = raw.get("parent_game")
        if isinstance(parent, int):
            add_edge(parent, raw["id"], CHILD_EDGE_TYPE.get(game_type(raw), "related"))
        if include_editions and isinstance(raw.get("version_parent"), int):
            add_edge(raw["version_parent"], raw["id"], "edition")

    for rule in overrides.get("remove_edges", []):
        edges.pop((rule["from"], rule["to"]), None)
        edges.pop((rule["to"], rule["from"]), None)
    for rule in overrides.get("add_edges", []):
        edges.pop((rule["to"], rule["from"]), None)
        add_edge(rule["from"], rule["to"], rule.get("type", "related"), manual=True)

    lanes = assign_lanes(nodes, list(edges.values()), lane_titles, config.get("min_gap_days", 240))

    return {
        "nodes": sorted(nodes.values(), key=lambda n: n["id"]),
        "edges": sorted(edges.values(), key=lambda e: (e["from"], e["to"])),
        "lanes": lanes,
        "collector_editions": sorted(
            overrides.get("collector_editions", []),
            key=lambda c: (c.get("game_id", 0), c.get("date") or "", c.get("title", "")),
        ),
    }


def sort_key(node: dict) -> tuple:
    return (node["date"] is None, node["date"] or "", node["name"])


def assign_lanes(nodes: dict[int, dict], edges: list[dict], lane_titles: dict[int, str], min_gap_days: int) -> list[dict]:
    parent = {i: i for i in nodes}

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for e in edges:
        a, b = find(e["from"]), find(e["to"])
        if a != b:
            parent[a] = b

    groups: dict[int, list[dict]] = {}
    for node in nodes.values():
        groups.setdefault(find(node["id"]), []).append(node)

    has_incoming = {e["to"] for e in edges}
    lane_list = []
    for members in groups.values():
        members.sort(key=sort_key)
        roots = [n for n in members if n["id"] not in has_incoming] or members
        root = min(roots, key=sort_key)
        title = next((lane_titles[n["id"]] for n in members if n["id"] in lane_titles), root["name"])
        lane_list.append((root, title, members))
    lane_list.sort(key=lambda item: (*sort_key(item[0]), item[0]["id"]))

    lanes = []
    row = 0
    for lane_id, (root, title, members) in enumerate(lane_list):
        # sub-lanes: the original always stays on the first; the rest go greedily where they do not overlap in time
        ordered = [root] + [n for n in members if n is not root]
        row_ends: list[date | None] = []
        for node in ordered:
            d = date.fromisoformat(node["date"]) if node["date"] else None
            slot = None
            if d is None:
                slot = 0
            else:
                for i, last in enumerate(row_ends):
                    if last is None or (d - last).days >= min_gap_days:
                        slot = i
                        break
            if slot is None or not row_ends:
                row_ends.append(d)
                slot = len(row_ends) - 1
            elif d is not None:
                row_ends[slot] = d
            node["lane"] = lane_id
            node["row"] = row + slot
        rows = max(len(row_ends), 1)
        lanes.append({"id": lane_id, "title": title, "root": root["id"], "row": row, "rows": rows})
        row += rows
    return lanes


def diff_changelog(old: dict, new: dict, today: str) -> list[dict]:
    old_nodes = {n["id"]: n for n in old.get("nodes", [])}
    new_nodes = {n["id"]: n for n in new["nodes"]}
    entries = []
    for nid, node in new_nodes.items():
        prev = old_nodes.get(nid)
        if prev is None:
            entries.append({"date": today, "event": "added", "id": nid, "name": node["name"], "details": node["date"] or ""})
            continue
        if prev["date"] != node["date"]:
            entries.append(
                {"date": today, "event": "date_changed", "id": nid, "name": node["name"],
                 "details": f"{prev['date'] or '?'} → {node['date'] or '?'}"}
            )
        if prev["name"] != node["name"]:
            entries.append({"date": today, "event": "renamed", "id": nid, "name": node["name"], "details": prev["name"]})
        added_platforms = sorted(set(node["platforms"]) - set(prev["platforms"]))
        if added_platforms:
            entries.append(
                {"date": today, "event": "platform_added", "id": nid, "name": node["name"], "details": ", ".join(added_platforms)}
            )
    for nid, prev in old_nodes.items():
        if nid not in new_nodes:
            entries.append({"date": today, "event": "removed", "id": nid, "name": prev["name"], "details": ""})
    entries.sort(key=lambda e: (e["event"], e["name"], e["id"]))
    return entries


def dump(data) -> str:
    return json.dumps(data, ensure_ascii=False, indent=1, sort_keys=True) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", type=Path, default=ROOT / "data" / "raw.json")
    parser.add_argument("--config", type=Path, default=ROOT / "config.json")
    parser.add_argument("--overrides", type=Path, default=ROOT / "overrides.json")
    parser.add_argument("--out", type=Path, default=ROOT / "data" / "games.json")
    parser.add_argument("--changelog", type=Path, default=ROOT / "data" / "changelog.json")
    args = parser.parse_args()

    raw = json.loads(args.raw.read_text(encoding="utf-8"))
    config = json.loads(args.config.read_text(encoding="utf-8"))
    overrides = json.loads(args.overrides.read_text(encoding="utf-8")) if args.overrides.exists() else {}

    graph = build(raw["games"], config, overrides)

    old = json.loads(args.out.read_text(encoding="utf-8")) if args.out.exists() else None
    if old is not None and {k: v for k, v in old.items() if k != "generated_at"} == graph:
        print(f"Unchanged: {len(graph['nodes'])} games, {len(graph['edges'])} links, {len(graph['lanes'])} lanes")
        return

    now = datetime.now(timezone.utc)
    graph["generated_at"] = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(dump(graph), encoding="utf-8")
    print(f"Wrote: {len(graph['nodes'])} games, {len(graph['edges'])} links, {len(graph['lanes'])} lanes")

    changelog = json.loads(args.changelog.read_text(encoding="utf-8")) if args.changelog.exists() else []
    if old is not None:
        entries = diff_changelog(old, graph, now.date().isoformat())
        if entries:
            changelog = (entries + changelog)[:CHANGELOG_LIMIT]
            print(f"Changelog: +{len(entries)}")
    args.changelog.write_text(dump(changelog), encoding="utf-8")


if __name__ == "__main__":
    main()
