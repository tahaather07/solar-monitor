#!/usr/bin/env python3
"""Self-hosted Solar Monitor backend (zero external dependencies).

- Polls the EyeBond / SmartESS logger locally every ~2s (strictly READ-ONLY)
- Stores 2s raw telemetry + permanent hourly/daily/monthly/yearly rollups in SQLite
- Streams real-time SSE updates (/api/stream) + REST endpoints (/api/live, /api/history, /api/export.csv)
- Supports CORS + Bearer/query token auth for connecting a Vercel frontend via Tailscale Funnel
- Also serves ../frontend/ directly on your local LAN as an offline fallback
"""

from __future__ import annotations

import argparse
import gzip
import json
import logging
import math
import mimetypes
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from auth import AuthManager, is_trusted_proxy
from collector import EybondCollector
from features import EventMonitor, SolarForecast
from home_hub import HomeHubManager
from storage import SolarStorage

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("solar.server")

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"


def _read_git_head_fallback(repo_root: Path) -> tuple[str | None, str | None]:
    """Read HEAD SHA and branch directly from .git without spawning git (safe under SYSTEM)."""
    git_dir = repo_root / ".git"
    head_file = git_dir / "HEAD"
    if not head_file.is_file():
        return None, None
    try:
        head_raw = head_file.read_text(encoding="utf-8").strip()
        if head_raw.startswith("ref:"):
            ref = head_raw.split(":", 1)[1].strip()
            branch = ref.removeprefix("refs/heads/")
            ref_file = git_dir / ref
            if ref_file.is_file():
                sha = ref_file.read_text(encoding="utf-8").strip()
                return (sha if len(sha) >= 7 else None), branch
            packed = git_dir / "packed-refs"
            if packed.is_file():
                for line in packed.read_text(encoding="utf-8").splitlines():
                    if not line or line.startswith("#") or line.startswith("^"):
                        continue
                    parts = line.split(" ", 1)
                    if len(parts) == 2 and parts[1].strip() == ref:
                        return parts[0].strip(), branch
            return None, branch
        return (head_raw if len(head_raw) >= 7 else None), "detached"
    except Exception:
        return None, None


def load_release_info() -> dict[str, Any]:
    """Resolve running backend commit metadata from .release.json or .git."""
    info: dict[str, Any] = {
        "sha": None,
        "full_sha": None,
        "branch": None,
        "committed_at": None,
        "deployed_at": None,
    }
    release_file = BASE_DIR / ".release.json"
    if release_file.is_file():
        try:
            data = json.loads(release_file.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict):
                for key in ("sha", "full_sha", "branch", "committed_at", "deployed_at"):
                    if data.get(key):
                        info[key] = str(data[key])
        except Exception:
            pass

    repo_root = BASE_DIR.parent
    if not info["full_sha"]:
        full_sha, branch = _read_git_head_fallback(repo_root)
        if full_sha:
            info["full_sha"] = full_sha
            info["sha"] = full_sha[:7]
        if branch and not info["branch"]:
            info["branch"] = branch

    if info["full_sha"] and not info["sha"]:
        info["sha"] = info["full_sha"][:7]

    if not info["committed_at"] and (repo_root / ".git").exists():
        try:
            out = subprocess.check_output(
                ["git", "-c", f"safe.directory={repo_root.as_posix()}", "-C", str(repo_root), "log", "-1", "--format=%cI"],
                stderr=subprocess.DEVNULL,
                timeout=2.0,
                text=True,
            ).strip()
            if out:
                info["committed_at"] = out
        except Exception:
            pass

    return info


RELEASE_INFO = load_release_info()


class Broadcaster:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[queue.Queue[str], bool] = {}

    def subscribe(self, *, compact: bool = False) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=32)
        with self._lock:
            self._subs[q] = compact
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._lock:
            self._subs.pop(q, None)

    def _enqueue(self, q: queue.Queue[str], msg: str) -> None:
        try:
            q.put_nowait(msg)
        except queue.Full:
            try:
                q.get_nowait()
                q.put_nowait(msg)
            except Exception:
                pass

    def publish(self, event: str, data: dict[str, Any]) -> None:
        msg = f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"
        with self._lock:
            subs = list(self._subs.keys())
        for q in subs:
            self._enqueue(q, msg)

    def publish_sample(self, full_data: dict[str, Any], compact_data: dict[str, Any]) -> None:
        with self._lock:
            items = list(self._subs.items())
        if not items:
            return
        full_msg: str | None = None
        compact_msg: str | None = None
        for q, is_compact in items:
            if is_compact:
                if compact_msg is None:
                    compact_msg = f"event: sample\ndata: {json.dumps(compact_data, separators=(',', ':'))}\n\n"
                self._enqueue(q, compact_msg)
            else:
                if full_msg is None:
                    full_msg = f"event: sample\ndata: {json.dumps(full_data, separators=(',', ':'))}\n\n"
                self._enqueue(q, full_msg)


class SnapshotCache:
    """In-memory cache for recent samples & SQLite rollup stats.

    Avoids running 4-5 SQLite queries on every 1s poll and on every client connect,
    cutting DB read load by ~90% while letting /api/live and /api/stream answer in <1ms.
    """

    def __init__(self, storage: SolarStorage, *, meta_ttl_s: float = 15.0) -> None:
        self._storage = storage
        self._meta_ttl_s = meta_ttl_s
        self._lock = threading.Lock()
        self._recent: deque[dict[str, Any]] = deque(storage.recent_samples(limit=90), maxlen=90)
        self._meta: dict[str, Any] | None = None
        self._meta_at: float = 0.0
        self._meta_hour: int = -1

    def push_sample(self, sample: dict[str, Any]) -> None:
        with self._lock:
            if self._recent and self._recent[-1].get("ts") == sample.get("ts"):
                self._recent[-1] = dict(sample)
            else:
                self._recent.append(dict(sample))

    def get_recent(self, limit: int = 60) -> list[dict[str, Any]]:
        with self._lock:
            if limit <= 0:
                return []
            items = list(self._recent)
        return items[-limit:]

    def invalidate_meta(self) -> None:
        with self._lock:
            self._meta_at = -1e9

    def get_meta(self, *, force: bool = False) -> tuple[dict[str, Any], bool]:
        now = time.monotonic()
        cur_hour = datetime.now().hour
        with self._lock:
            if (
                not force
                and self._meta is not None
                and (now - self._meta_at) < self._meta_ttl_s
                and self._meta_hour == cur_hour
            ):
                return dict(self._meta), False

        fresh = {
            "db": self._storage.db_stats(),
            "today": self._storage.get_today_overview(),
            "rolling_15m": self._storage.rolling_avg_power(900),
            "events": self._storage.recent_events(limit=25),
        }
        with self._lock:
            self._meta = fresh
            self._meta_at = now
            self._meta_hour = cur_hour
        return dict(fresh), True

    def build_full_snapshot(
        self,
        collector: EybondCollector,
        events: EventMonitor,
        *,
        forecast: SolarForecast | None = None,
        include_recent: bool = False,
        force_meta: bool = False,
    ) -> tuple[dict[str, Any], bool]:
        snap = collector.get_snapshot()
        meta, refreshed = self.get_meta(force=force_meta)
        snap.update(meta)
        snap["grid_outage"] = events.grid_outage_payload()
        snap["version"] = RELEASE_INFO
        sys_info: dict[str, Any] = {
            "battery_kwh": collector.battery_kwh,
            "inverter_label": (collector.inverter_info.get("model_label") or "Hybrid Inverter (Protocol 3)"),
        }
        if forecast is not None:
            sys_info.update(
                {
                    "array_kwp": forecast.array_kwp,
                    "forecast_city": forecast.city,
                    "forecast_lat": forecast.lat,
                    "forecast_lon": forecast.lon,
                }
            )
        snap["system"] = sys_info
        if include_recent:
            snap["recent"] = self.get_recent(limit=60)
        return snap, refreshed

    def build_compact_sample(
        self,
        collector: EybondCollector,
        events: EventMonitor,
    ) -> dict[str, Any]:
        snap = collector.get_snapshot()
        with self._lock:
            rolling = (self._meta or {}).get("rolling_15m")
        payload: dict[str, Any] = {
            "connected": snap["connected"],
            "state": snap["state"],
            "last_sample_ts": snap["last_sample_ts"],
            "uptime_s": snap["uptime_s"],
            "poll_interval": snap["poll_interval"],
            "sample": snap["sample"],
            "grid_outage": events.grid_outage_payload(),
        }
        if rolling is not None:
            payload["rolling_15m"] = rolling
        return payload


class AppContext:
    def __init__(
        self,
        collector: EybondCollector,
        storage: SolarStorage,
        broadcaster: Broadcaster,
        events: EventMonitor,
        forecast: SolarForecast,
        auth: AuthManager,
        cache: SnapshotCache,
        *,
        cors_origins: list[str] | None = None,
        trusted_proxies: list[str] | None = None,
        home_hub: HomeHubManager | None = None,
    ) -> None:
        self.collector = collector
        self.storage = storage
        self.broadcaster = broadcaster
        self.events = events
        self.forecast = forecast
        self.auth = auth
        self.cache = cache
        self.cors_origins = [o.strip().rstrip("/") for o in (cors_origins or []) if o and o.strip()]
        self.trusted_proxies = [
            p.strip()
            for p in (trusted_proxies if trusted_proxies is not None else ["127.0.0.1", "::1"])
            if p and p.strip()
        ]
        self.home_hub = home_hub


def make_handler(ctx: AppContext):
    class SolarHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            # Keep terminal logs clean (only log errors / non-SSE noise)
            if args and str(args[0]).startswith("GET /api/stream"):
                log.info("SSE client connected from %s", self.client_address[0])

        def _cors_headers(self) -> list[str]:
            """Emit smart CORS headers and return any extra `Vary` header tokens."""
            allowlist = ctx.cors_origins
            origin = (self.headers.get("Origin") or "").strip().rstrip("/")

            if allowlist:
                if "*" in allowlist:
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                    self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                    self.send_header("Access-Control-Max-Age", "86400")
                    return []
                if origin and origin in allowlist:
                    self.send_header("Access-Control-Allow-Origin", origin)
                    self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                    self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                    self.send_header("Access-Control-Allow-Private-Network", "true")
                    self.send_header("Access-Control-Max-Age", "86400")
                    return ["Origin"]
                return []

            # Empty allowlist: block cross-origin snooping when auth is OFF;
            # when auth is ON (Bearer token), allow remote dashboards out of the box without PNA.
            if ctx.auth.enabled:
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                self.send_header("Access-Control-Max-Age", "86400")
            return []

        def _client_ip(self) -> str:
            # Only trust X-Forwarded-For when the direct peer is in trusted_proxies.
            # Walk right-to-left and pick the rightmost untrusted hop so client-supplied
            # left-hand entries cannot defeat login rate limiting.
            peer = self.client_address[0]
            if is_trusted_proxy(peer, ctx.trusted_proxies):
                parts = [p.strip() for p in self.headers.get("X-Forwarded-For", "").split(",") if p.strip()]
                if parts:
                    for hop in reversed(parts):
                        if not is_trusted_proxy(hop, ctx.trusted_proxies):
                            return hop
                    return parts[0]
            return peer

        def _check_auth(self, qs: dict[str, list[str]]) -> bool:
            xff = self.headers.get("X-Forwarded-For", "")
            proxied = bool(xff or self.headers.get("X-Real-IP") or self.headers.get("Forwarded"))
            return ctx.auth.authorize_request(
                client_ip=self.client_address[0],
                auth_header=self.headers.get("Authorization", ""),
                query_token=qs.get("token", [""])[0],
                forwarded_for=xff,
                proxied=proxied,
            )

        def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
            body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            use_gzip = (
                len(body) > 1024
                and "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
            )
            if use_gzip:
                body = gzip.compress(body, compresslevel=5)
            self.send_response(status)
            vary = self._cors_headers()
            vary.append("Accept-Encoding")
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Vary", ", ".join(vary))
            if use_gzip:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            vary = self._cors_headers()
            if vary:
                self.send_header("Vary", ", ".join(vary))
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _read_json_body(self, max_bytes: int = 32768) -> tuple[dict[str, Any] | None, tuple[str, int] | None]:
            raw_len = self.headers.get("Content-Length")
            if raw_len is None or raw_len.strip() == "":
                length = 0
            else:
                try:
                    length = int(raw_len.strip())
                except ValueError:
                    return None, ("invalid_content_length", HTTPStatus.BAD_REQUEST)
            if length < 0:
                return None, ("invalid_content_length", HTTPStatus.BAD_REQUEST)
            if length > max_bytes:
                return None, ("payload_too_large", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                parsed = json.loads(raw.decode("utf-8"))
                if not isinstance(parsed, dict):
                    return None, ("invalid_json", HTTPStatus.BAD_REQUEST)
                return parsed, None
            except Exception:
                return None, ("invalid_json", HTTPStatus.BAD_REQUEST)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if path == "/api/login":
                if not ctx.auth.enabled:
                    self._send_json({"ok": True, "auth_required": False, "token": ""})
                    return

                cip = self._client_ip()
                locked = ctx.auth.is_locked_out(cip)
                if locked > 0:
                    self._send_json(
                        {"error": "rate_limited", "retry_after_s": locked},
                        status=HTTPStatus.TOO_MANY_REQUESTS,
                    )
                    return

                body, body_err = self._read_json_body(max_bytes=4096)
                if body_err is not None or body is None:
                    err_code, err_status = body_err or ("invalid_json", HTTPStatus.BAD_REQUEST)
                    self._send_json({"error": err_code}, status=err_status)
                    return

                username = str(body.get("username") or "")
                password = str(body.get("password") or "")
                ok = ctx.auth.verify_credentials(username, password)

                if not ok:
                    rem = ctx.auth.record_failure(cip)
                    log.warning("Failed login attempt from %s (%d tries left)", cip, rem)
                    self._send_json(
                        {"error": "Invalid username or password", "remaining_attempts": rem},
                        status=HTTPStatus.UNAUTHORIZED,
                    )
                    return

                ctx.auth.clear_failures(cip)
                issued = ctx.auth.issue_session_token()
                log.info("Successful login from %s", cip)
                self._send_json({"ok": True, **issued})
                return

            if path.startswith("/api/home/"):
                if not self._check_auth(qs):
                    self._send_json({"error": "unauthorized"}, status=HTTPStatus.UNAUTHORIZED)
                    return
                if ctx.home_hub is None:
                    self._send_json({"ok": False, "error": "home_hub_disabled"}, status=HTTPStatus.SERVICE_UNAVAILABLE)
                    return
                body, body_err = self._read_json_body(max_bytes=65536)
                if body_err is not None or body is None:
                    err_code, err_status = body_err or ("invalid_json", HTTPStatus.BAD_REQUEST)
                    self._send_json({"ok": False, "error": err_code}, status=err_status)
                    return

                snap_sample = (ctx.collector.get_snapshot() or {}).get("sample") or {}
                load_now = snap_sample.get("load_w")

                if path == "/api/home/tuya/qr-start":
                    res = ctx.home_hub.tuya_qr_start(str(body.get("user_code") or ""))
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                    return
                if path == "/api/home/tuya/qr-complete":
                    res = ctx.home_hub.tuya_qr_complete(
                        str(body.get("qr_token") or ""),
                        str(body.get("user_code") or ""),
                    )
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                    return
                if path == "/api/home/tuya/sync":
                    res = ctx.home_hub.tuya_sync()
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_GATEWAY)
                    return
                if path == "/api/home/cloud-remote/command":
                    res = ctx.home_hub.send_cloud_command(
                        str(body.get("remote_id") or ""),
                        body.get("commands") if isinstance(body.get("commands"), list) else [],
                        body.get("state_patch") if isinstance(body.get("state_patch"), dict) else None,
                    )
                    res["load_before_w"] = load_now
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_GATEWAY)
                    return
                if path == "/api/home/cloud-remote/meta":
                    res = ctx.home_hub.update_cloud_remote_meta(
                        str(body.get("remote_id") or ""),
                        custom_name=body.get("custom_name") if "custom_name" in body else None,
                        room=body.get("room") if "room" in body else None,
                        hidden=bool(body["hidden"]) if "hidden" in body else None,
                    )
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                    return
                if path == "/api/home/hub/test":
                    ver_raw = body.get("version")
                    ver = float(ver_raw) if ver_raw is not None else None
                    res = ctx.home_hub.update_and_test_hub(
                        str(body.get("hub_id") or ""),
                        str(body.get("ip") or ""),
                        version=ver,
                    )
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_GATEWAY)
                    return
                if path == "/api/home/learn":
                    timeout_s = int(body.get("timeout_s") or 15)
                    res = ctx.home_hub.learn_local_ir(str(body.get("hub_id") or ""), timeout_s=timeout_s)
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                    return
                if path == "/api/home/local-remote/create":
                    res = ctx.home_hub.create_local_remote(
                        name=str(body.get("name") or ""),
                        hub_id=str(body.get("hub_id") or ""),
                        room=str(body.get("room") or "Lounge"),
                        category=str(body.get("category") or "tv"),
                        icon=str(body.get("icon") or "remote"),
                    )
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                    return
                if path == "/api/home/local-remote/delete":
                    res = ctx.home_hub.delete_local_remote(str(body.get("remote_id") or ""))
                    self._send_json(res)
                    return
                if path == "/api/home/local-remote/button/add":
                    res = ctx.home_hub.add_local_button(
                        remote_id=str(body.get("remote_id") or ""),
                        label=str(body.get("label") or ""),
                        base64_code=str(body.get("base64_code") or ""),
                        icon=str(body.get("icon") or ""),
                        group_name=str(body.get("group_name") or "main"),
                    )
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                    return
                if path == "/api/home/local-remote/button/delete":
                    res = ctx.home_hub.delete_local_button(str(body.get("button_id") or ""))
                    self._send_json(res)
                    return
                if path == "/api/home/local-remote/send":
                    res = ctx.home_hub.send_local_ir(
                        button_id=str(body.get("button_id") or "") or None,
                        hub_id=str(body.get("hub_id") or "") or None,
                        base64_code=str(body.get("base64_code") or "") or None,
                    )
                    res["load_before_w"] = load_now
                    self._send_json(res, status=HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_GATEWAY)
                    return

                self._send_json({"error": "not_found"}, status=HTTPStatus.NOT_FOUND)
                return

            self._send_json({"error": "not_found"}, status=HTTPStatus.NOT_FOUND)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if path == "/api/health":
                snap = ctx.collector.get_snapshot()
                self._send_json(
                    {
                        "ok": True,
                        "auth_required": ctx.auth.enabled and not self._check_auth(qs),
                        "auth_enabled": ctx.auth.enabled,
                        "password_login": ctx.auth.password_login_enabled,
                        "connected": snap["connected"],
                        "state": snap["state"],
                        "last_sample_ts": snap["last_sample_ts"],
                        "uptime_s": snap["uptime_s"],
                        "rtt_ms": (snap["sample"] or {}).get("rtt_ms"),
                        "version": RELEASE_INFO,
                    }
                )
                return

            if path.startswith("/api/"):
                if not self._check_auth(qs):
                    self._send_json({"error": "unauthorized"}, status=HTTPStatus.UNAUTHORIZED)
                    return

                if path == "/api/live":
                    snap, _ = ctx.cache.build_full_snapshot(
                        ctx.collector, ctx.events, forecast=ctx.forecast, include_recent=True
                    )
                    self._send_json(snap)
                    return

                if path == "/api/events":
                    lim_s = qs.get("limit", ["50"])[0]
                    try:
                        lim = int(lim_s) if lim_s else 50
                    except ValueError:
                        self._send_json({"error": "invalid_query_parameter", "param": "limit"}, status=HTTPStatus.BAD_REQUEST)
                        return
                    self._send_json({"events": ctx.storage.recent_events(limit=min(200, max(1, lim)))})
                    return

                if path == "/api/forecast":
                    lat_s = qs.get("lat", [None])[0]
                    lon_s = qs.get("lon", [None])[0]
                    city = qs.get("city", [None])[0]
                    kwp_s = qs.get("kwp", [None])[0]
                    try:
                        lat_v = float(lat_s) if lat_s is not None and lat_s != "" else None
                        lon_v = float(lon_s) if lon_s is not None and lon_s != "" else None
                        kwp_v = float(kwp_s) if kwp_s is not None and kwp_s != "" else None
                        for v in (lat_v, lon_v, kwp_v):
                            if v is not None and not math.isfinite(v):
                                raise ValueError("non_finite")
                    except ValueError:
                        self._send_json({"error": "invalid_query_parameter"}, status=HTTPStatus.BAD_REQUEST)
                        return
                    data = ctx.forecast.get(
                        lat=lat_v,
                        lon=lon_v,
                        city=city,
                        array_kwp=kwp_v,
                    )
                    self._send_json(data)
                    return

                if path == "/api/history":
                    range_kind = qs.get("range", ["day"])[0]
                    if range_kind not in ("day", "month", "year", "total"):
                        range_kind = "day"
                    date_str = qs.get("date", [None])[0]
                    data = ctx.storage.get_history(range_kind, date_str)
                    self._send_json(data)
                    return

                if path == "/api/series":
                    range_kind = qs.get("range", ["day"])[0]
                    date_str = qs.get("date", [None])[0]
                    step_s_raw = qs.get("step", ["900"])[0]
                    try:
                        step_s = int(step_s_raw) if step_s_raw else 900
                    except ValueError:
                        self._send_json({"error": "invalid_query_parameter", "param": "step"}, status=HTTPStatus.BAD_REQUEST)
                        return
                    data = ctx.storage.get_zoom_series(range_kind, date_str, step_s)
                    self._send_json(data)
                    return

                if path == "/api/planner":
                    days_raw = qs.get("days", ["7"])[0]
                    spike_raw = qs.get("spike_min", ["10"])[0]
                    try:
                        days = int(days_raw) if days_raw else 7
                        spike_min = int(spike_raw) if spike_raw else 10
                    except ValueError:
                        self._send_json({"error": "invalid_query_parameter"}, status=HTTPStatus.BAD_REQUEST)
                        return
                    data = ctx.storage.get_load_planner_profile(days=days, spike_max_min=spike_min)
                    self._send_json(data)
                    return

                if path == "/api/battery-health":
                    nom_raw = qs.get("nominal_kwh", [None])[0]
                    try:
                        nom = float(nom_raw) if nom_raw is not None and nom_raw != "" else ctx.collector.battery_kwh
                        if not math.isfinite(nom):
                            raise ValueError("non_finite")
                    except ValueError:
                        self._send_json({"error": "invalid_query_parameter", "param": "nominal_kwh"}, status=HTTPStatus.BAD_REQUEST)
                        return
                    data = ctx.storage.get_battery_health_diagnostics(nominal_kwh=nom)
                    self._send_json(data)
                    return

                if path == "/api/mppt":
                    days_raw = qs.get("days", ["7"])[0]
                    date_str = qs.get("date", [None])[0]
                    kwp_raw = qs.get("kwp", [None])[0]
                    try:
                        days = int(days_raw) if days_raw else 7
                        kwp = float(kwp_raw) if kwp_raw is not None and kwp_raw != "" else ctx.forecast.array_kwp
                        if not math.isfinite(kwp):
                            raise ValueError("non_finite")
                    except ValueError:
                        self._send_json({"error": "invalid_query_parameter"}, status=HTTPStatus.BAD_REQUEST)
                        return
                    data = ctx.storage.get_mppt_diagnostics(days=days, date_str=date_str, kwp=kwp)
                    self._send_json(data)
                    return

                if path == "/api/export.csv":
                    csv_data = ctx.storage.export_csv(limit=10000).encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    vary = self._cors_headers()
                    if vary:
                        self.send_header("Vary", ", ".join(vary))
                    self.send_header("Content-Type", "text/csv; charset=utf-8")
                    self.send_header("Content-Disposition", 'attachment; filename="solar-history.csv"')
                    self.send_header("Content-Length", str(len(csv_data)))
                    self.end_headers()
                    self.wfile.write(csv_data)
                    return

                if path == "/api/stream":
                    compact = qs.get("mode", [""])[0].lower() == "compact"
                    self._handle_sse(compact=compact)
                    return

                if path == "/api/home/overview":
                    if ctx.home_hub is None:
                        self._send_json({"ok": False, "error": "home_hub_disabled"}, status=HTTPStatus.SERVICE_UNAVAILABLE)
                        return
                    self._send_json(ctx.home_hub.get_overview())
                    return

                self._send_json({"error": "not_found"}, status=HTTPStatus.NOT_FOUND)
                return

            # Serve static frontend files for local LAN access
            self._serve_static(path)

        def _handle_sse(self, *, compact: bool = False) -> None:
            self.send_response(HTTPStatus.OK)
            vary = self._cors_headers()
            if vary:
                self.send_header("Vary", ", ".join(vary))
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()

            q = ctx.broadcaster.subscribe(compact=compact)
            try:
                # Immediately push full state + recent 60 samples from RAM (1-round-trip boot)
                snap, _ = ctx.cache.build_full_snapshot(
                    ctx.collector, ctx.events, forecast=ctx.forecast, include_recent=True
                )
                init_msg = f"event: snapshot\ndata: {json.dumps(snap, separators=(',', ':'))}\n\n"
                self.wfile.write(init_msg.encode("utf-8"))
                self.wfile.flush()

                while True:
                    try:
                        msg = q.get(timeout=15.0)
                        self.wfile.write(msg.encode("utf-8"))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                ctx.broadcaster.unsubscribe(q)

        def _serve_static(self, req_path: str) -> None:
            dist_dir = FRONTEND_DIR / "dist"
            static_root = dist_dir if (dist_dir / "index.html").is_file() else FRONTEND_DIR
            rel = req_path.lstrip("/") or "index.html"
            target = (static_root / rel).resolve()
            if not str(target).startswith(str(static_root.resolve())) or not target.is_file():
                target = static_root / "index.html"
            if not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND, "Frontend not found")
                return
            mime, _ = mimetypes.guess_type(str(target))
            data = target.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", mime or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            cache = "public, max-age=31536000, immutable" if "/assets/" in req_path else "no-cache"
            self.send_header("Cache-Control", cache)
            self.end_headers()
            self.wfile.write(data)

    return SolarHandler


def load_config() -> dict[str, Any]:
    cfg_path = BASE_DIR / "config.json"
    cfg: dict[str, Any] = {
        "logger_ip": "",
        "expected_pn": "",
        "local_ip": None,
        "callback_port": 8899,
        "bind_host": "0.0.0.0",
        "http_port": 8080,
        "poll_interval": 1.0,
        "db_write_interval": 2.0,
        "battery_kwh": 10.0,
        "array_kwp": 5.0,
        "inverter_label": "Hybrid Inverter (Protocol 3)",
        "api_token": "",
        "auth_username": "admin",
        "password_hash": "",
        "session_secret": "",
        "lan_bypass_auth": False,
        "cors_origins": [],
        "trusted_proxies": ["127.0.0.1", "::1"],
        "ntfy_topic": "",
        "forecast_lat": 51.5072,
        "forecast_lon": -0.1276,
        "forecast_city": "London",
        "db_path": str(BASE_DIR / "data" / "solar.db"),
    }
    if cfg_path.is_file():
        try:
            cfg.update(json.loads(cfg_path.read_text(encoding="utf-8-sig")))
        except Exception as e:
            log.warning("Failed to parse config.json: %s", e)

    # Env var overrides
    if os.environ.get("SOLAR_LOGGER_IP"):
        cfg["logger_ip"] = os.environ["SOLAR_LOGGER_IP"]
    if os.environ.get("SOLAR_BIND_HOST"):
        cfg["bind_host"] = os.environ["SOLAR_BIND_HOST"]
    if os.environ.get("SOLAR_HTTP_PORT"):
        cfg["http_port"] = int(os.environ["SOLAR_HTTP_PORT"])
    if os.environ.get("SOLAR_CALLBACK_PORT"):
        cfg["callback_port"] = int(os.environ["SOLAR_CALLBACK_PORT"])
    if os.environ.get("SOLAR_POLL_INTERVAL"):
        cfg["poll_interval"] = float(os.environ["SOLAR_POLL_INTERVAL"])
    if os.environ.get("SOLAR_API_TOKEN"):
        cfg["api_token"] = os.environ["SOLAR_API_TOKEN"]
    if os.environ.get("SOLAR_BATTERY_KWH"):
        cfg["battery_kwh"] = float(os.environ["SOLAR_BATTERY_KWH"])
    if os.environ.get("SOLAR_ARRAY_KWP"):
        cfg["array_kwp"] = float(os.environ["SOLAR_ARRAY_KWP"])
    if os.environ.get("SOLAR_INVERTER_LABEL"):
        cfg["inverter_label"] = os.environ["SOLAR_INVERTER_LABEL"]
    if os.environ.get("SOLAR_CORS_ORIGINS"):
        cfg["cors_origins"] = [
            o.strip() for o in os.environ["SOLAR_CORS_ORIGINS"].split(",") if o.strip()
        ]
    return cfg


def main() -> None:
    cfg = load_config()
    p = argparse.ArgumentParser(description="Local Read-Only Solar Inverter Monitor Server")
    p.add_argument("--host", default=cfg["bind_host"])
    p.add_argument("--logger-ip", default=cfg["logger_ip"])
    p.add_argument("--local-ip", default=cfg["local_ip"])
    p.add_argument("--callback-port", type=int, default=cfg["callback_port"])
    p.add_argument("--port", type=int, default=cfg["http_port"])
    p.add_argument("--poll", type=float, default=cfg["poll_interval"])
    p.add_argument("--battery-kwh", type=float, default=cfg["battery_kwh"])
    p.add_argument("--array-kwp", type=float, default=cfg["array_kwp"])
    p.add_argument("--inverter-label", default=cfg["inverter_label"])
    p.add_argument("--token", default=cfg["api_token"])
    p.add_argument("--db", default=cfg["db_path"])
    args = p.parse_args()

    storage = SolarStorage(args.db)
    broadcaster = Broadcaster()
    events = EventMonitor(storage, ntfy_topic=cfg.get("ntfy_topic", ""))
    cache = SnapshotCache(storage, meta_ttl_s=15.0)
    db_write_interval = max(1.0, float(cfg.get("db_write_interval", 2.0)))
    db_write_state: dict[str, Any] = {
        "last_ts": 0.0,
        "mode": None,
        "outage": False,
        "fault": 0,
        "warning": 0,
    }
    forecast = SolarForecast(
        lat=float(cfg.get("forecast_lat", 51.5072)),
        lon=float(cfg.get("forecast_lon", -0.1276)),
        city=str(cfg.get("forecast_city", "London")),
        array_kwp=float(args.array_kwp),
        storage=storage,
    )

    auth = AuthManager(
        username=str(cfg.get("auth_username") or "admin"),
        password_hash=str(cfg.get("password_hash") or ""),
        api_token=str(args.token or ""),
        session_secret=str(cfg.get("session_secret") or ""),
        lan_bypass=bool(cfg.get("lan_bypass_auth", False)),
    )

    def on_sample(sample: dict[str, Any]) -> None:
        cache.push_sample(sample)
        prev_outage = events.grid_outage_active
        events.process_sample(sample)
        outage_changed = events.grid_outage_active != prev_outage

        # Persist to SQLite at the safe ~2s cadence (or immediately on mode/outage/fault change)
        # so faster ~1s live telemetry never bloats solar.db or doubles SSD writes.
        now_m = time.monotonic()
        mode_now = sample.get("mode")
        fault_now = sample.get("fault", 0)
        warn_now = sample.get("warning", 0)
        state_changed = (
            outage_changed
            or mode_now != db_write_state["mode"]
            or fault_now != db_write_state["fault"]
            or warn_now != db_write_state["warning"]
        )
        if state_changed or (now_m - db_write_state["last_ts"]) >= db_write_interval:
            storage.record_sample(sample)
            db_write_state["last_ts"] = now_m
            db_write_state["mode"] = mode_now
            db_write_state["outage"] = events.grid_outage_active
            db_write_state["fault"] = fault_now
            db_write_state["warning"] = warn_now

        if outage_changed:
            cache.invalidate_meta()

        full_snap, meta_refreshed = cache.build_full_snapshot(
            collector, events, forecast=forecast, include_recent=False
        )
        if meta_refreshed or outage_changed:
            # Periodic (~15s) or event-driven full snapshot keeps today/db/events fresh for compact clients
            broadcaster.publish("snapshot", full_snap)
        else:
            compact_delta = cache.build_compact_sample(collector, events)
            broadcaster.publish_sample(full_snap, compact_delta)

    def on_state_change(snap: dict[str, Any]) -> None:
        full_snap, _ = cache.build_full_snapshot(
            collector, events, forecast=forecast, include_recent=False
        )
        broadcaster.publish("snapshot", full_snap)

    def on_ip_change(old_ip: str, new_ip: str) -> None:
        storage.record_event(
            int(time.time()),
            "ip_change",
            "info",
            "Logger IP Updated",
            f"Wi-Fi logger automatically rediscovered after DHCP change: {old_ip} → {new_ip}.",
        )
        cache.invalidate_meta()
        # Persist discovered IP if config.json exists
        cfg_file = BASE_DIR / "config.json"
        if cfg_file.is_file():
            try:
                cur = json.loads(cfg_file.read_text(encoding="utf-8-sig"))
                cur["logger_ip"] = new_ip
                cfg_file.write_text(json.dumps(cur, indent=2) + "\n", encoding="utf-8")
            except Exception:
                pass

    collector = EybondCollector(
        logger_ip=args.logger_ip,
        expected_pn=str(cfg.get("expected_pn") or ""),
        local_ip=args.local_ip,
        callback_port=args.callback_port,
        poll_interval=args.poll,
        battery_kwh=args.battery_kwh,
        inverter_label=args.inverter_label,
        on_sample=on_sample,
        on_state_change=on_state_change,
        on_ip_change=on_ip_change,
    )
    cors_origins = cfg.get("cors_origins")
    if not isinstance(cors_origins, list):
        cors_origins = []
    trusted_proxies = cfg.get("trusted_proxies")
    if not isinstance(trusted_proxies, list):
        trusted_proxies = ["127.0.0.1", "::1"]
    home_hub = HomeHubManager(Path(args.db).resolve().parent)
    ctx = AppContext(
        collector,
        storage,
        broadcaster,
        events,
        forecast,
        auth,
        cache,
        cors_origins=[str(x) for x in cors_origins],
        trusted_proxies=[str(x) for x in trusted_proxies],
        home_hub=home_hub,
    )

    collector.start()

    # Low-priority background daemon for daily SQLite WAL maintenance & rotating gzip backups
    maint_stop = threading.Event()

    def _maintenance_loop() -> None:
        # Wait 90s after boot so startup stays instant, then check every 6h (runs backup at most once per 24h)
        if maint_stop.wait(90.0):
            return
        while not maint_stop.is_set():
            try:
                storage.maybe_run_maintenance(min_interval_s=86400.0, keep_backups=7)
            except Exception as e:
                log.debug("Background maintenance loop error: %s", e)
            maint_stop.wait(6 * 3600.0)

    threading.Thread(target=_maintenance_loop, name="sqlite-maintenance", daemon=True).start()

    httpd = ThreadingHTTPServer((args.host, args.port), make_handler(ctx))
    httpd.daemon_threads = True

    def handle_exit(signum: int, _frame: Any) -> None:
        log.info("Shutting down cleanly (signal %d)...", signum)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, handle_exit)
    signal.signal(signal.SIGTERM, handle_exit)

    log.info("Solar Monitor running at http://localhost:%d (bind=%s, LAN: http://%s:%d)", args.port, args.host, collector.local_ip, args.port)
    if auth.enabled:
        log.info("Authentication: ENABLED (password=%s, token=%s, lan_bypass=%s)", auth.password_login_enabled, bool(auth.api_token), auth.lan_bypass)
    else:
        log.info("Authentication: OFF (run `python3 backend/set_password.py` to set a dashboard password)")
        if args.host in ("0.0.0.0", "::", ""):
            log.warning(
                "WARNING: Server is bound to %s with authentication disabled. "
                "Run `python3 backend/set_password.py` or set `bind_host` to `127.0.0.1` before exposing on a shared network.",
                args.host,
            )

    # On Windows, hold ES_CONTINUOUS | ES_SYSTEM_REQUIRED so the display can turn off cleanly
    # while blocking Modern Standby (S0) from ever suspending Python, Wi-Fi, or Tailscale.
    win_wake_lock = False
    if os.name == "nt":
        try:
            import ctypes
            ES_CONTINUOUS = 0x80000000
            ES_SYSTEM_REQUIRED = 0x00000001
            ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
            win_wake_lock = True
            log.info("Windows Modern Standby wake-lock active (ES_SYSTEM_REQUIRED; display may still sleep).")
        except Exception as e:
            log.warning("Could not acquire Windows wake-lock: %s", e)

    try:
        httpd.serve_forever()
    finally:
        if win_wake_lock:
            try:
                import ctypes
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
            except Exception:
                pass
        maint_stop.set()
        collector.stop()
        storage.close()
        home_hub.close()
        log.info("Stopped cleanly; logger released back to ess.eybond.com.")


if __name__ == "__main__":
    main()
