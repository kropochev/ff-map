"""Minimal IGDB client: Twitch auth, rate limits, retries, pagination."""

import os
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
API_URL = "https://api.igdb.com/v4"
TOKEN_URL = "https://id.twitch.tv/oauth2/token"
MIN_INTERVAL = 0.3  # IGDB allows 4 requests per second
PAGE_SIZE = 500
RETRIES = 6


def load_dotenv(path: Path = ROOT / ".env") -> None:
    """Load variables from .env for a local run (Actions sets them through env)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip("'\""))


class IGDB:
    def __init__(self) -> None:
        load_dotenv()
        client_id = os.environ.get("TWITCH_CLIENT_ID")
        client_secret = os.environ.get("TWITCH_CLIENT_SECRET")
        missing = [n for n, v in (("TWITCH_CLIENT_ID", client_id), ("TWITCH_CLIENT_SECRET", client_secret)) if not v]
        if missing:
            raise SystemExit(f"Missing environment variables: {', '.join(missing)} (see README)")

        self.session = requests.Session()
        resp = self.session.post(
            TOKEN_URL,
            params={"client_id": client_id, "client_secret": client_secret, "grant_type": "client_credentials"},
            timeout=30,
        )
        if resp.status_code != 200:
            message = resp.json().get("message", "") if resp.headers.get("content-type", "").startswith("application/json") else ""
            raise SystemExit(f"Twitch auth failed: HTTP {resp.status_code} {message}")
        token = resp.json()["access_token"]
        self.session.headers.update(
            {"Client-ID": client_id, "Authorization": f"Bearer {token}", "Accept": "application/json"}
        )
        self._last_request = 0.0

    def query(self, endpoint: str, body: str) -> list:
        for attempt in range(RETRIES):
            wait = MIN_INTERVAL - (time.monotonic() - self._last_request)
            if wait > 0:
                time.sleep(wait)
            self._last_request = time.monotonic()
            try:
                resp = self.session.post(f"{API_URL}/{endpoint}", data=body.encode("utf-8"), timeout=60)
            except requests.RequestException as exc:
                print(f"  network error ({exc.__class__.__name__}), retry {attempt + 1}/{RETRIES}")
                time.sleep(2**attempt)
                continue
            if resp.status_code == 429 or resp.status_code >= 500:
                print(f"  HTTP {resp.status_code}, retry {attempt + 1}/{RETRIES}")
                time.sleep(2**attempt)
                continue
            if resp.status_code != 200:
                raise RuntimeError(f"IGDB /{endpoint}: HTTP {resp.status_code}: {resp.text[:1000]}")
            return resp.json()
        raise RuntimeError(f"IGDB /{endpoint}: retry limit exceeded")

    def query_all(self, endpoint: str, body: str) -> list:
        """body without limit/offset; pages through results by PAGE_SIZE."""
        results: list = []
        offset = 0
        while True:
            page = self.query(endpoint, f"{body} limit {PAGE_SIZE}; offset {offset};")
            results.extend(page)
            if len(page) < PAGE_SIZE:
                return results
            offset += PAGE_SIZE
