# Final Fantasy: series map

**Live site: <https://kropochev.github.io/ff-map/>**

An interactive map of the Final Fantasy series on a timeline: originals, remakes, remasters, ports, expanded editions, expansions, and spin-offs, with the links between them. Data comes from [IGDB](https://www.igdb.com). Details are in [plan.md](plan.md).

## Local setup

```bash
python3 -m venv .venv
.venv/bin/pip install -r scripts/requirements.txt
```

Put Twitch/IGDB keys in `.env` at the repo root (the file is listed in `.gitignore`):

```
TWITCH_CLIENT_ID=...
TWITCH_CLIENT_SECRET=...
```

Look up collection and franchise ids once, then write them into `config.json` (`collections`, `franchises`):

```bash
.venv/bin/python scripts/find_ids.py "Final Fantasy" "Dissidia" "Chocobo"
```

Build the data and open the site:

```bash
.venv/bin/python scripts/fetch_igdb.py    # → data/raw.json
.venv/bin/python scripts/build_graph.py   # → data/games.json, data/changelog.json
.venv/bin/python scripts/serve.py         # → http://127.0.0.1:8000/
```

To check the frontend without API keys, use the sample dataset:

```bash
.venv/bin/python scripts/build_graph.py --raw scripts/fixtures/sample_raw.json \
  --overrides scripts/fixtures/sample_overrides.json \
  --out tmp/sample/games.json --changelog tmp/sample/changelog.json
.venv/bin/python scripts/serve.py --data tmp/sample
```

## Configuration

- `config.json`: which games belong to the series (`collections`, `franchises`, `include_games`, `exclude_games`), IGDB record types to drop (`exclude_game_types`), whether editions are separate nodes (`include_editions`), the minimum gap in days between games on the same sub-lane (`min_gap_days`), and how mainline entries are recognized (`mainline_games`, `mainline_pattern`).
- `overrides.json`: manual corrections on top of IGDB (`add_edges`, `remove_edges`, `exclude`, `patch`, `collector_editions`). The format is described in plan.md. An example is in `scripts/fixtures/sample_overrides.json`.

## Using the map

The mouse wheel or a pinch changes the zoom, and dragging pans the map. Zooming in replaces dots with covers, then with labels. Clicking a game opens a detail panel. From the keyboard: Tab moves between games, Enter opens the panel, Esc closes it. When the map has focus, the arrow keys pan it, `+` and `-` change the zoom, and `0` fits the whole map.

## Publishing on GitHub Pages

1. Add the secrets `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` under Settings → Secrets and variables → Actions.
2. Under Settings → Pages, set Source to **GitHub Actions**.
3. Push to `main`. The workflow `.github/workflows/update.yml` refreshes `data/` once a day and publishes the site.
