# Interactive Final Fantasy series map on a timeline

A static site on GitHub Pages. A Python script in GitHub Actions pulls data from IGDB once a day and stores it as JSON in the repository. API keys live in GitHub Secrets and never reach the client.

## 1. Goal and how it works

- Show every game in the series (main entries, remakes, remasters, ports, expanded editions, spin-offs) on one map.
- The horizontal axis is time. Links between games are arrows.
- The map can be dragged with the mouse and zoomed with the wheel.
- Help collectors: "owned / want" marks, a "What's new" section, and manual notes about collector's editions.

**Data flow:**

```
IGDB API ──► fetch_igdb.py ──► build_graph.py ──► data/games.json ──► GitHub Pages ──► browser (D3.js)
 (secrets)    (Actions, daily cron)               (commit in repo)                    (images from the IGDB CDN)
```

## 2. Display: a map on a timeline

### 2.1. Layout

- **X axis:** time, from the first release date (`d3.scaleTime`).
- **Y axis:** lanes. One lane is one line: an original and every derivative (remakes, remasters, ports, expanded editions). For example: FFVII, FFVII Remake, Rebirth, Crisis Core, Advent Children, and the ports.
- Lanes are sorted by the original's date, so the series chronology runs from top to bottom.
- Positions are computed deterministically (not a force graph), so the map looks the same on every load.
- Games without a date go in a separate zone on the right ("date unknown").

### 2.2. Interaction

- Drag the background and zoom with the wheel (`d3.zoom`).
- Zooming on X changes the time scale: decades from far away, years and months up close. The date axis is redrawn through `transform.rescaleX`.
- **Semantic zoom (levels of detail):**
  - far: colored dots by record type;
  - closer: covers;
  - closer still: labels with the title, platforms, and date.
- Hovering a node highlights related nodes and edges.
- Clicking a node opens a side panel: cover, every platform and region with dates, an IGDB link, related games, and "owned / want" buttons.
- Filters: type (mainline, remakes, remasters, ports, spin-offs), platform, year range.
- Search by title, then center the map on the match.
- Touch support (pinch, drag).

### 2.3. Arrows and colors

| Edge type | Meaning |
|---|---|
| remake | a remake of the original |
| remaster | a remaster |
| port | a port to another platform |
| expanded | an expanded edition |
| expansion / standalone | an expansion / a standalone expansion |
| manual | a link added by hand (marked in the UI) |

Each type has its own color and line style. Do not rely on color alone: use a different dash pattern (solid, dashed).

### 2.4. Technology

- **D3.js + SVG** (d3-zoom, d3-scale, d3-axis). Enough for 200–400 nodes.
- If the node count reaches several thousand, switch to Canvas.
- Alternatives: Cytoscape.js (the time axis and semantic zoom would have to be built by hand), vis-timeline (good for a timeline, but it does not draw links).

## 3. Repository layout

```
ff-map/
├── .github/
│   └── workflows/
│       └── update.yml          # data build + Pages deploy
├── scripts/
│   ├── fetch_igdb.py           # pull from IGDB
│   ├── build_graph.py          # normalize, edges, lanes, overrides
│   └── requirements.txt        # requests
├── config.json                 # IGDB collection/franchise ids, settings
├── overrides.json              # manual fixes and collector's editions
├── data/
│   ├── raw.json                # raw IGDB response (for debugging and diffs)
│   ├── games.json              # final data for the site
│   └── changelog.json          # change log
├── site/
│   ├── index.html
│   ├── app.js
│   └── style.css
├── plan.md
└── README.md
```

## 4. Implementation steps

### Step 1. IGDB access

1. Register at [dev.twitch.tv](https://dev.twitch.tv) and enable 2FA.
2. Create an application (category Application Integration) and get a **Client ID** and **Client Secret**.
3. In the repository, open Settings → Secrets and variables → Actions and add:
   - `TWITCH_CLIENT_ID`
   - `TWITCH_CLIENT_SECRET`
4. The token comes from `POST https://id.twitch.tv/oauth2/token` with `grant_type=client_credentials`. A token lasts about 60 days, so it is simpler to request a new one on every run.

### Step 2. Decide what belongs to the series (`config.json`)

In IGDB, Final Fantasy is split across several collections and franchises (the main series, Compilation of FFVII, Crystal Chronicles, Dissidia, Tactics, and others).

1. Look up the ids once with queries to `/collections` and `/franchises` by name.
2. Write them into `config.json`:

```json
{
  "collections": [],
  "franchises": [],
  "include_games": [],
  "exclude_games": [],
  "image_size": "t_cover_big"
}
```

3. Review the list of games found and decide what to include (for example, whether mobile spin-offs and crossovers belong).

### Step 3. Fetch script (`fetch_igdb.py`)

1. **Auth:** get a token and send requests to `https://api.igdb.com/v4/games` with headers `Client-ID` and `Authorization: Bearer <token>`. The request body is Apicalypse text.
2. **Game query** with `where collections = (...) | franchises = (...)` and these fields:

```
name, slug, url, summary, first_release_date, game_type,
cover.image_id,
platforms.name, platforms.abbreviation,
release_dates.date, release_dates.human, release_dates.platform, release_dates.release_region,
remakes, remasters, ports, expanded_games, expansions, standalone_expansions,
parent_game, version_parent,
collections, franchises
```

3. **Pagination:** at most 500 records per request; page with `offset`.
4. **Rate limits:** 4 requests per second. Pause between requests and retry with a delay on a 429 response.
5. **Fetch related games.** If `remakes`, `ports`, and similar fields contain an id that is not in the dump, fetch it with a separate `where id = (...)` query. Otherwise the graph will have dangling links.
6. Save the raw result to `data/raw.json` (sorted by id, with stable formatting).
7. Read secrets only from environment variables. Never log the token.

### Step 4. Build the graph (`build_graph.py`)

1. **Nodes:** id, title, slug, record type, first release date, cover `image_id`, platforms, releases by region and platform, IGDB link.
2. **Edges:** from `remakes`, `remasters`, `ports`, `expanded_games`, `expansions`, `standalone_expansions`, `version_parent`, `parent_game`. An edge has a type and a direction (from the original to the derivative). Drop duplicates (a link listed from both sides).
3. **Lanes:**
   - find connected components (an original and all derivatives);
   - each component is a lane;
   - sort lanes by the original's date;
   - if a lane has many derivatives that overlap on the X axis, spread them across sub-lanes.
4. **Dates:** use `first_release_date`. If it is missing, use the earliest `release_dates` entry. Otherwise set `date: null` (the "date unknown" zone).
5. **Apply `overrides.json`** (see step 5).
6. **Write `data/games.json`:** keys and nodes sorted, format stable, so commit diffs stay clean.
7. **Change log:** compare the new `games.json` with the previous one and append entries to `data/changelog.json`: date, event type (game added, date changed, platform added), id, and title.

Example `games.json` shape:

```json
{
  "generated_at": "2026-10-27T03:00:00Z",
  "nodes": [
    {
      "id": 1234,
      "name": "Final Fantasy VII",
      "type": "main_game",
      "date": "1997-01-31",
      "cover": "co1abc",
      "platforms": ["PS1", "PC", "Switch"],
      "releases": [{"platform": "PS1", "region": "Japan", "date": "1997-01-31"}],
      "url": "https://www.igdb.com/games/...",
      "lane": 6
    }
  ],
  "edges": [
    {"from": 1234, "to": 5678, "type": "remake", "manual": false}
  ],
  "lanes": [{"id": 6, "title": "Final Fantasy VII", "root": 1234}],
  "collector_editions": []
}
```

### Step 5. Manual fixes (`overrides.json`)

Needed because IGDB is community-filled and links are often incomplete (a port exists, but there is no link back to the original). The file is applied on top of IGDB data, so the automatic update does not overwrite it.

```json
{
  "add_edges": [{"from": 1, "to": 2, "type": "port"}],
  "remove_edges": [{"from": 3, "to": 4}],
  "exclude": [999],
  "patch": {
    "1234": {"date": "1997-01-31", "name": "Final Fantasy VII", "lane_title": "Final Fantasy VII"}
  },
  "collector_editions": [
    {
      "title": "Final Fantasy VII Remake Deluxe Edition",
      "game_id": 5678,
      "platform": "PS4",
      "region": "EU",
      "date": "2020-04-10",
      "url": "",
      "note": ""
    }
  ]
}
```

- `add_edges`: add missing links (marked as "manual" in the UI).
- `remove_edges`, `exclude`: drop wrong links and extra games.
- `patch`: fix a date, title, or lane.
- `collector_editions`: physical and collector's editions that IGDB does not distinguish (Collector's Edition, Limited Run, and similar).

### Step 6. GitHub Actions (`.github/workflows/update.yml`)

**Triggers:** `schedule` (once a day), `workflow_dispatch` (manual run), `push` to `main`.

**Permissions:** `contents: write`, `pages: write`, `id-token: write`.

**Concurrency:** group `pages`, so parallel runs do not conflict.

**Steps:**
1. `actions/checkout`
2. `actions/setup-python` (Python 3.12) and `pip install -r scripts/requirements.txt`
3. Run `python scripts/fetch_igdb.py` and `python scripts/build_graph.py` with secrets in `env`
4. If `data/` changed (`git diff --quiet`), commit and push as `github-actions[bot]`
5. Assemble the publish folder: the contents of `site/` plus `data/`
6. `actions/upload-pages-artifact`
7. `actions/deploy-pages`

**Notes:**
- Commits from `GITHUB_TOKEN` do not trigger other workflows, so the Pages deploy happens in the same workflow.
- In public repositories GitHub disables a scheduled workflow after 60 days without activity. Add a keepalive step (for example an empty commit once a month, or an action that refreshes the schedule), or re-enable it by hand from time to time.
- Cron in Actions can lag by tens of minutes; for a daily run that does not matter.
- Under Settings → Pages, set Source to **GitHub Actions**.

### Step 7. Frontend (`site/`)

1. `index.html` loads D3 (a CDN URL pinned to a version, or a local copy) and `app.js`.
2. `app.js` reads `data/games.json` with `fetch`.
3. **SVG layers** (bottom to top): background and lane lines, time axis, edges with arrows, nodes, highlight.
4. **Zoom and pan:** `d3.zoom` with `scaleExtent` and `translateExtent` limits. The X axis is recomputed through `transform.rescaleX`; Y moves with the pan.
5. **Levels of detail** are chosen from the zoom factor (dots, covers, labels).
6. **Covers:** loaded directly from `https://images.igdb.com/igdb/image/upload/t_cover_big/<image_id>.jpg` (use `t_thumb` for small nodes). Load only nodes in the visible area. `<img>` needs neither auth nor CORS.
7. **Side panel** with every edition of the selected game, platforms, regions, dates, and links.
8. **Filters and search** (type, platform, years, title).
9. **Collection:** "owned / want" state in `localStorage`, JSON export and import for moving between devices. Wrap reads and writes in `try/catch`.
10. **"What's new":** a list from `changelog.json` (the latest 30–50 entries).
11. **Responsive layout:** on a phone the side panel slides up from the bottom; gestures for control.
12. **Accessibility:** keyboard navigation between nodes, labels for screen readers, not color alone.
13. **Footer:** "Data from IGDB.com", plus a note that covers belong to their rights holders.

### Step 8. Check and launch

1. **Local run:** set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in the environment, run both scripts, and inspect `games.json`.
2. **Gap check:** compare the game list with the Final Fantasy Wiki and fix missing or wrong entries through `overrides.json`.
3. **Local site preview:** `python -m http.server` from the root (serve `site/` with access to `data/`). For local development, `data/` can be copied into `site/data/` temporarily.
4. Push to `main`, enable Pages, and run the workflow by hand.
5. Check on desktop and phone: zoom, pan, click, filters, cover loading.

### Step 9. Possible follow-ups

- Prices and collector's editions from PriceCharting (if an API is available) or from a local list.
- Notifications about new entries through a Telegram bot from the same workflow.
- A mode switch: timeline or a plain relationship graph (force layout).
- Multilingual titles through `alternative_names`.
- Collection stats (how many games are owned, by platform).
- Export the visible part of the map to PNG/SVG.

## 5. Risks and mitigations

| Risk | Mitigation |
|---|---|
| IGDB has no links between remakes, ports, and originals | An `overrides.json` layer, with a "manual" mark in the UI |
| IGDB does not distinguish physical and collector's editions | A `collector_editions` section in `overrides.json` |
| Some games land in the series for unclear reasons (compilations, Pixel Remaster, Origins) | Explicit `include_games` and `exclude_games` in `config.json` |
| The Actions schedule turns off after 60 days without activity | A keepalive step, or re-enable it by hand |
| API limits (4 requests/s) | Pauses, retry on 429, cache the result in the repository |
| Secrets leak into logs | Environment variables only; never print tokens |
| Covers may fail to load | A fallback on `<img>` error, showing the title instead of the picture |

## 6. Work order

1. Get IGDB keys and add the secrets to the repository.
2. Find collection and franchise ids and fill in `config.json`.
3. Write `fetch_igdb.py` and see what IGDB actually returns.
4. Write `build_graph.py` and produce the first `games.json`.
5. Fill in `overrides.json` from the review.
6. Build the frontend: static layout first, then zoom and pan, then the panel, filters, and collection.
7. Set up the workflow and the Pages deploy.
8. Add "What's new", keepalive, and any follow-ups.
