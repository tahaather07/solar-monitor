"""Isolated Home IR Hub controller (Tuya Smart Life Sync + Direct Local LAN).

Strictly opt-in & isolated from core solar monitoring:
- Core Solara remains zero-dependency Python stdlib. Optional packages
  (`tuya-device-sharing-sdk` for Smart Life sync, `tinytuya` for <20ms local LAN
  IR learn & blast) are imported lazily only when invoked.
- All runtime state & secrets live inside gitignored `backend/data/`:
  - `backend/data/home.db` (SQLite WAL: hubs, cloud remotes, local learned remotes & buttons)
  - `backend/data/home_session.json` (auto-refreshing Smart Life QR OAuth session)
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

log = logging.getLogger("solar.home")

TUYA_HA_CLIENT_ID = "HA_3y9q4ak7g4ephrvke"
TUYA_HA_SCHEMA = "haauthorize"


def _has_module(name: str) -> bool:
    try:
        __import__(name)
        return True
    except Exception:
        return False


class _FileTokenListener:
    """Persists refreshed tuya_sharing access/refresh tokens atomically."""

    def __init__(self, on_update) -> None:  # type: ignore[no-untyped-def]
        self._on_update = on_update

    def update_token(self, token_info: dict[str, Any]) -> None:
        try:
            self._on_update(token_info)
        except Exception as e:
            log.warning("Failed to persist refreshed Tuya token: %s", e)


class HomeHubManager:
    """Manages Smart Life virtual IR remotes & direct local LAN Tuya IR blasters."""

    def __init__(self, data_dir: str | Path) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "home.db"
        self.session_path = self.data_dir / "home_session.json"

        self._db_lock = threading.Lock()
        self._tuya_lock = threading.Lock()
        self._hub_locks_guard = threading.Lock()
        self._hub_locks: dict[str, threading.Lock] = {}

        self._manager: Any = None
        self._session: dict[str, Any] | None = None

        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_db()
        self._load_session_from_disk()

    def _init_db(self) -> None:
        with self._db_lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS ir_hubs (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    product_id TEXT DEFAULT '',
                    ip TEXT DEFAULT '',
                    local_key TEXT DEFAULT '',
                    version REAL DEFAULT 3.3,
                    control_type INTEGER DEFAULT 1,
                    online INTEGER DEFAULT 0,
                    last_seen_ts INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS cloud_remotes (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    custom_name TEXT DEFAULT '',
                    room TEXT DEFAULT 'Home',
                    category TEXT DEFAULT '',
                    product_name TEXT DEFAULT '',
                    online INTEGER DEFAULT 1,
                    hidden INTEGER DEFAULT 0,
                    functions_json TEXT DEFAULT '{}',
                    status_range_json TEXT DEFAULT '{}',
                    state_json TEXT DEFAULT '{}',
                    updated_ts INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS local_remotes (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    room TEXT DEFAULT 'Lounge',
                    category TEXT DEFAULT 'custom',
                    hub_id TEXT NOT NULL,
                    icon TEXT DEFAULT 'remote',
                    created_ts INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS local_buttons (
                    id TEXT PRIMARY KEY,
                    remote_id TEXT NOT NULL,
                    label TEXT NOT NULL,
                    icon TEXT DEFAULT '',
                    group_name TEXT DEFAULT 'main',
                    base64_code TEXT NOT NULL,
                    sort_order INTEGER DEFAULT 0,
                    created_ts INTEGER DEFAULT 0,
                    FOREIGN KEY (remote_id) REFERENCES local_remotes(id) ON DELETE CASCADE
                );
                """
            )
            self._conn.commit()

    def close(self) -> None:
        with self._db_lock:
            try:
                self._conn.close()
            except Exception:
                pass

    def _hub_lock(self, hub_id: str) -> threading.Lock:
        with self._hub_locks_guard:
            lk = self._hub_locks.get(hub_id)
            if lk is None:
                lk = threading.Lock()
                self._hub_locks[hub_id] = lk
            return lk

    # ── Session persistence ──────────────────────────────────────────────

    def _load_session_from_disk(self) -> None:
        if not self.session_path.is_file():
            self._session = None
            return
        try:
            data = json.loads(self.session_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("token_info") and data.get("endpoint"):
                self._session = data
        except Exception as e:
            log.warning("Failed to read home_session.json: %s", e)
            self._session = None

    def _save_session_to_disk(self, session: dict[str, Any]) -> None:
        tmp = self.session_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(session, indent=2), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        tmp.replace(self.session_path)
        self._session = session

    def _on_token_refreshed(self, new_token_info: dict[str, Any]) -> None:
        if not self._session:
            return
        updated = dict(self._session)
        updated["token_info"] = dict(new_token_info)
        self._save_session_to_disk(updated)
        log.info("Refreshed Smart Life OAuth token persisted.")

    def _get_tuya_manager(self) -> Any:
        if not self._session:
            raise RuntimeError("Smart Life account is not linked yet.")
        try:
            from tuya_sharing import Manager  # type: ignore[import-not-found]
        except ImportError as e:
            raise RuntimeError(
                "tuya-device-sharing-sdk is not installed on the backend host."
            ) from e

        if self._manager is not None:
            return self._manager

        s = self._session
        self._manager = Manager(
            client_id=s.get("client_id") or TUYA_HA_CLIENT_ID,
            user_code=s["user_code"],
            terminal_id=s["terminal_id"],
            end_point=s["endpoint"],
            token_response=dict(s["token_info"]),
            listener=_FileTokenListener(self._on_token_refreshed),
        )
        return self._manager

    # ── Overview / Read APIs ─────────────────────────────────────────────

    def get_overview(self) -> dict[str, Any]:
        with self._db_lock:
            hub_rows = self._conn.execute(
                "SELECT id, name, product_id, ip, local_key, version, control_type, online, last_seen_ts "
                "FROM ir_hubs ORDER BY online DESC, name ASC"
            ).fetchall()
            cloud_rows = self._conn.execute(
                "SELECT id, name, custom_name, room, category, product_name, online, hidden, "
                "functions_json, status_range_json, state_json, updated_ts "
                "FROM cloud_remotes ORDER BY hidden ASC, online DESC, room ASC, name ASC"
            ).fetchall()
            local_rows = self._conn.execute(
                "SELECT id, name, room, category, hub_id, icon, created_ts "
                "FROM local_remotes ORDER BY room ASC, name ASC"
            ).fetchall()
            btn_rows = self._conn.execute(
                "SELECT id, remote_id, label, icon, group_name, sort_order, created_ts "
                "FROM local_buttons ORDER BY sort_order ASC, created_ts ASC"
            ).fetchall()

        buttons_by_remote: dict[str, list[dict[str, Any]]] = {}
        for b in btn_rows:
            buttons_by_remote.setdefault(b["remote_id"], []).append(
                {
                    "id": b["id"],
                    "remote_id": b["remote_id"],
                    "label": b["label"],
                    "icon": b["icon"] or "",
                    "group_name": b["group_name"] or "main",
                    "sort_order": b["sort_order"] or 0,
                }
            )

        hubs = [
            {
                "id": h["id"],
                "name": h["name"],
                "product_id": h["product_id"] or "",
                "ip": h["ip"] or "",
                "has_local_key": bool(h["local_key"]),
                "version": float(h["version"] or 3.3),
                "control_type": int(h["control_type"] or 1),
                "online": bool(h["online"]),
                "last_seen_ts": int(h["last_seen_ts"] or 0),
            }
            for h in hub_rows
        ]

        cloud_remotes = []
        hidden_count = 0
        for r in cloud_rows:
            is_hidden = bool(r["hidden"])
            if is_hidden:
                hidden_count += 1
            try:
                funcs = json.loads(r["functions_json"] or "{}")
            except Exception:
                funcs = {}
            try:
                status_range = json.loads(r["status_range_json"] or "{}")
            except Exception:
                status_range = {}
            try:
                st = json.loads(r["state_json"] or "{}")
            except Exception:
                st = {}
            cloud_remotes.append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "display_name": (r["custom_name"] or "").strip() or r["name"],
                    "custom_name": r["custom_name"] or "",
                    "room": r["room"] or "Home",
                    "category": r["category"] or "",
                    "product_name": r["product_name"] or "",
                    "online": bool(r["online"]),
                    "hidden": is_hidden,
                    "functions": list(funcs.keys()),
                    "function_specs": funcs,
                    "status_range": status_range,
                    "state": st,
                    "updated_ts": int(r["updated_ts"] or 0),
                }
            )

        local_remotes = [
            {
                "id": lr["id"],
                "name": lr["name"],
                "room": lr["room"] or "Lounge",
                "category": lr["category"] or "custom",
                "hub_id": lr["hub_id"],
                "icon": lr["icon"] or "remote",
                "buttons": buttons_by_remote.get(lr["id"], []),
                "created_ts": int(lr["created_ts"] or 0),
            }
            for lr in local_rows
        ]

        return {
            "ok": True,
            "linked": self._session is not None,
            "drivers": {
                "tuya_sharing": _has_module("tuya_sharing"),
                "tinytuya": _has_module("tinytuya"),
            },
            "hubs": hubs,
            "cloud_remotes": cloud_remotes,
            "local_remotes": local_remotes,
            "hidden_count": hidden_count,
        }

    # ── Smart Life QR Login & Sync (Engine 1) ────────────────────────────

    def tuya_qr_start(self, user_code: str) -> dict[str, Any]:
        uc = user_code.strip()
        if not uc:
            return {"ok": False, "error": "Please enter your Smart Life User Code."}
        try:
            from tuya_sharing import LoginControl  # type: ignore[import-not-found]
        except ImportError:
            return {
                "ok": False,
                "error": "tuya-device-sharing-sdk is not installed on the backend host.",
            }

        try:
            lc = LoginControl()
            resp = lc.qr_code(TUYA_HA_CLIENT_ID, TUYA_HA_SCHEMA, uc)
        except Exception as e:
            return {"ok": False, "error": f"Failed to request Smart Life QR: {e}"}

        if not resp.get("success"):
            return {
                "ok": False,
                "error": resp.get("msg") or f"Tuya error {resp.get('code')}",
            }

        qr_token = str((resp.get("result") or {}).get("qrcode") or "")
        if not qr_token:
            return {"ok": False, "error": "Tuya did not return a QR token."}

        return {
            "ok": True,
            "qr_token": qr_token,
            "qr_uri": f"tuyaSmart--qrLogin?token={qr_token}",
        }

    def tuya_qr_complete(self, qr_token: str, user_code: str) -> dict[str, Any]:
        uc = user_code.strip()
        tok = qr_token.strip()
        if not uc or not tok:
            return {"ok": False, "error": "Missing qr_token or user_code."}
        try:
            from tuya_sharing import LoginControl  # type: ignore[import-not-found]
        except ImportError:
            return {
                "ok": False,
                "error": "tuya-device-sharing-sdk is not installed on the backend host.",
            }

        try:
            lc = LoginControl()
            ok, info = lc.login_result(tok, TUYA_HA_CLIENT_ID, uc)
        except Exception as e:
            return {"ok": False, "error": f"QR confirmation check failed: {e}"}

        if not ok:
            return {
                "ok": False,
                "pending": True,
                "error": info.get("msg") or "Not confirmed yet — scan in Smart Life and tap Confirm.",
            }

        session = {
            "client_id": TUYA_HA_CLIENT_ID,
            "user_code": uc,
            "terminal_id": info["terminal_id"],
            "endpoint": info["endpoint"],
            "token_info": {
                "t": info.get("t"),
                "uid": info.get("uid"),
                "expire_time": info.get("expire_time"),
                "access_token": info.get("access_token"),
                "refresh_token": info.get("refresh_token"),
            },
        }
        with self._tuya_lock:
            self._save_session_to_disk(session)
            self._manager = None

        sync_res = self.tuya_sync()
        return {"ok": True, "synced": sync_res}

    def _infer_room(self, name: str, existing_room: str | None = None) -> str:
        if existing_room:
            return existing_room
        low = name.lower()
        if "lounge" in low:
            return "Lounge"
        if "taha" in low or "bedroom" in low or "room" in low:
            return "Taha Room"
        return "Lounge"

    def tuya_sync(self) -> dict[str, Any]:
        with self._tuya_lock:
            try:
                mgr = self._get_tuya_manager()
                mgr.update_device_cache()
            except Exception as e:
                return {"ok": False, "error": str(e)}

            now = int(time.time())
            hubs_synced = 0
            remotes_synced = 0

            with self._db_lock:
                for dev_id, d in mgr.device_map.items():
                    cat = str(getattr(d, "category", "") or "")
                    name = str(getattr(d, "name", "") or dev_id)
                    prod_id = str(getattr(d, "product_id", "") or "")
                    prod_name = str(getattr(d, "product_name", "") or "")
                    online = 1 if getattr(d, "online", False) else 0
                    lk = str(getattr(d, "local_key", "") or "")
                    is_sub = bool(getattr(d, "sub", False))

                    if cat == "wnykq" and not is_sub:
                        existing = self._conn.execute(
                            "SELECT ip, version, control_type FROM ir_hubs WHERE id=?",
                            (dev_id,),
                        ).fetchone()
                        ip = existing["ip"] if existing else ""
                        ver = existing["version"] if existing else 3.3
                        ctype = existing["control_type"] if existing else 1
                        self._conn.execute(
                            """
                            INSERT INTO ir_hubs (id, name, product_id, ip, local_key, version, control_type, online, last_seen_ts)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET
                                name=excluded.name,
                                product_id=excluded.product_id,
                                local_key=CASE WHEN excluded.local_key != '' THEN excluded.local_key ELSE ir_hubs.local_key END,
                                online=excluded.online,
                                last_seen_ts=excluded.last_seen_ts
                            """,
                            (dev_id, name, prod_id, ip, lk, ver, ctype, online, now),
                        )
                        hubs_synced += 1
                    elif cat.startswith("infrared_") or is_sub:
                        funcs = {
                            k: {
                                "code": getattr(v, "code", k),
                                "type": getattr(v, "type", "STRING"),
                                "values": getattr(v, "values", ""),
                            }
                            for k, v in (getattr(d, "function", None) or {}).items()
                        }
                        srange = {
                            k: {
                                "code": getattr(v, "code", k),
                                "type": getattr(v, "type", "STRING"),
                                "values": getattr(v, "values", ""),
                            }
                            for k, v in (getattr(d, "status_range", None) or {}).items()
                        }
                        existing = self._conn.execute(
                            "SELECT custom_name, room, hidden, state_json FROM cloud_remotes WHERE id=?",
                            (dev_id,),
                        ).fetchone()
                        custom_name = existing["custom_name"] if existing else ""
                        room = self._infer_room(name, existing["room"] if existing else None)
                        hidden = existing["hidden"] if existing else 0
                        state_json = (
                            existing["state_json"]
                            if existing and existing["state_json"]
                            else json.dumps(
                                {"power": False, "temp": 24, "mode": 0, "fan": 0}
                                if cat == "infrared_ac"
                                else {}
                            )
                        )
                        self._conn.execute(
                            """
                            INSERT INTO cloud_remotes (
                                id, name, custom_name, room, category, product_name,
                                online, hidden, functions_json, status_range_json, state_json, updated_ts
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET
                                name=excluded.name,
                                category=excluded.category,
                                product_name=excluded.product_name,
                                online=excluded.online,
                                functions_json=excluded.functions_json,
                                status_range_json=excluded.status_range_json,
                                updated_ts=excluded.updated_ts
                            """,
                            (
                                dev_id,
                                name,
                                custom_name,
                                room,
                                cat,
                                prod_name,
                                online,
                                hidden,
                                json.dumps(funcs, separators=(",", ":")),
                                json.dumps(srange, separators=(",", ":")),
                                state_json,
                                now,
                            ),
                        )
                        remotes_synced += 1
                self._conn.commit()

        return {
            "ok": True,
            "hubs_synced": hubs_synced,
            "remotes_synced": remotes_synced,
        }

    def send_cloud_command(
        self,
        remote_id: str,
        commands: list[dict[str, Any]],
        state_patch: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if not remote_id or not commands:
            return {"ok": False, "error": "Missing remote_id or commands."}

        with self._tuya_lock:
            try:
                mgr = self._get_tuya_manager()
                t0 = time.monotonic()
                resp = mgr.customer_api.post(
                    f"/v1.1/m/thing/{remote_id}/commands",
                    None,
                    {"commands": commands},
                )
                rtt_ms = round((time.monotonic() - t0) * 1000)
            except Exception as e:
                return {"ok": False, "error": f"Smart Life command failed: {e}"}

        if not isinstance(resp, dict) or not resp.get("success"):
            msg = resp.get("msg") if isinstance(resp, dict) else str(resp)
            return {"ok": False, "error": msg or "Command rejected by Tuya.", "rtt_ms": rtt_ms}

        new_state: dict[str, Any] = {}
        with self._db_lock:
            row = self._conn.execute(
                "SELECT state_json FROM cloud_remotes WHERE id=?",
                (remote_id,),
            ).fetchone()
            if row:
                try:
                    new_state = json.loads(row["state_json"] or "{}")
                except Exception:
                    new_state = {}
                if isinstance(state_patch, dict):
                    new_state.update(state_patch)
                self._conn.execute(
                    "UPDATE cloud_remotes SET state_json=?, updated_ts=? WHERE id=?",
                    (json.dumps(new_state, separators=(",", ":")), int(time.time()), remote_id),
                )
                self._conn.commit()

        return {
            "ok": True,
            "transport": "cloud",
            "rtt_ms": rtt_ms,
            "state": new_state,
        }

    def update_cloud_remote_meta(
        self,
        remote_id: str,
        *,
        custom_name: str | None = None,
        room: str | None = None,
        hidden: bool | None = None,
    ) -> dict[str, Any]:
        with self._db_lock:
            row = self._conn.execute(
                "SELECT custom_name, room, hidden FROM cloud_remotes WHERE id=?",
                (remote_id,),
            ).fetchone()
            if not row:
                return {"ok": False, "error": "Remote not found."}
            next_name = row["custom_name"] if custom_name is None else custom_name.strip()[:60]
            next_room = row["room"] if room is None else (room.strip()[:40] or "Home")
            next_hidden = row["hidden"] if hidden is None else (1 if hidden else 0)
            self._conn.execute(
                "UPDATE cloud_remotes SET custom_name=?, room=?, hidden=? WHERE id=?",
                (next_name, next_room, next_hidden, remote_id),
            )
            self._conn.commit()
        return {"ok": True}

    # ── Direct Local LAN IR Control (Engine 2: tinytuya v3.3 DP 201) ─────

    def _get_hub_row(self, hub_id: str) -> sqlite3.Row | None:
        with self._db_lock:
            return self._conn.execute(
                "SELECT id, name, ip, local_key, version, control_type FROM ir_hubs WHERE id=?",
                (hub_id,),
            ).fetchone()

    def _open_local_ir(self, hub: sqlite3.Row, *, ip_override: str | None = None, timeout: float = 3.0) -> Any:
        try:
            from tinytuya.Contrib import IRRemoteControlDevice  # type: ignore[import-not-found]
        except ImportError as e:
            raise RuntimeError("tinytuya is not installed on the backend host.") from e

        # Bypass upstream tinytuya bug where print_pulses crashes on odd-byte compressed IR codes
        IRRemoteControlDevice.print_pulses = staticmethod(lambda *a, **k: "")

        ip = (ip_override or hub["ip"] or "").strip()
        if not ip:
            raise RuntimeError(f"Set the local LAN IP for '{hub['name']}' first.")
        if not hub["local_key"]:
            raise RuntimeError(f"No local_key stored for '{hub['name']}'. Re-sync Smart Life.")

        ir = IRRemoteControlDevice(
            dev_id=hub["id"],
            address=ip,
            local_key=hub["local_key"],
            version=float(hub["version"] or 3.3),
            control_type=int(hub["control_type"] or 1),
        )
        ir.set_socketTimeout(timeout)
        ir.set_socketRetryLimit(1)
        return ir

    def update_and_test_hub(self, hub_id: str, ip: str, version: float | None = None) -> dict[str, Any]:
        clean_ip = ip.strip()
        hub = self._get_hub_row(hub_id)
        if not hub:
            return {"ok": False, "error": "Hub not found."}

        with self._db_lock:
            self._conn.execute(
                "UPDATE ir_hubs SET ip=?, version=? WHERE id=?",
                (clean_ip, float(version if version is not None else (hub["version"] or 3.3)), hub_id),
            )
            self._conn.commit()
        hub = self._get_hub_row(hub_id)
        assert hub is not None

        if not clean_ip:
            return {"ok": True, "tested": False}

        with self._hub_lock(hub_id):
            t0 = time.monotonic()
            try:
                ir = self._open_local_ir(hub, ip_override=clean_ip, timeout=2.5)
                st = ir.status()
                rtt_ms = round((time.monotonic() - t0) * 1000)
                try:
                    ir.close()
                except Exception:
                    pass
            except Exception as e:
                return {"ok": False, "error": f"Local LAN probe failed: {e}"}

        ok = isinstance(st, dict) and "Error" not in st
        if ok:
            with self._db_lock:
                self._conn.execute(
                    "UPDATE ir_hubs SET online=1, last_seen_ts=? WHERE id=?",
                    (int(time.time()), hub_id),
                )
                self._conn.commit()
        return {
            "ok": ok,
            "rtt_ms": rtt_ms,
            "status": st if ok else None,
            "error": None if ok else (st.get("Error") if isinstance(st, dict) else "No response from hub"),
        }

    def learn_local_ir(self, hub_id: str, timeout_s: int = 20) -> dict[str, Any]:
        hub = self._get_hub_row(hub_id)
        if not hub:
            return {"ok": False, "error": "IR Hub not found."}

        timeout_s = max(5, min(45, int(timeout_s)))
        captured: str | None = None
        deadline = time.monotonic() + timeout_s

        with self._hub_lock(hub_id):
            try:
                ir = self._open_local_ir(hub, timeout=3.0)
                try:
                    while time.monotonic() < deadline:
                        rem = max(3, int(deadline - time.monotonic()))
                        code = ir.receive_button(timeout=rem)
                        if isinstance(code, str):
                            # Filter tiny ambient IR noise glitches (<20 chars) and keep listening
                            if len(code) >= 20:
                                captured = code
                                break
                        elif code is None:
                            break
                        else:
                            break
                finally:
                    try:
                        ir.close()
                    except Exception:
                        pass
            except Exception as e:
                return {"ok": False, "error": f"Learn mode error: {e}"}

        if not captured:
            return {
                "ok": False,
                "error": "No IR signal captured in time. Point your remote directly at the blaster and press once.",
            }

        pulse_count = 0
        try:
            from tinytuya.Contrib import IRRemoteControlDevice  # type: ignore[import-not-found]
            pulses = IRRemoteControlDevice.base64_to_pulses(captured)
            pulse_count = len(pulses) if pulses else 0
        except Exception:
            # Compressed/odd-byte Tuya IR frames are valid to replay directly even if raw unpack fails
            pulse_count = len(captured)

        return {
            "ok": True,
            "base64_code": captured,
            "pulse_count": pulse_count,
        }

    def send_local_ir(
        self,
        *,
        button_id: str | None = None,
        hub_id: str | None = None,
        base64_code: str | None = None,
    ) -> dict[str, Any]:
        target_hub_id = hub_id
        target_code = base64_code
        if button_id:
            with self._db_lock:
                row = self._conn.execute(
                    """
                    SELECT b.base64_code, r.hub_id
                    FROM local_buttons b
                    JOIN local_remotes r ON r.id = b.remote_id
                    WHERE b.id = ?
                    """,
                    (button_id,),
                ).fetchone()
            if not row:
                return {"ok": False, "error": "Button not found."}
            target_hub_id = row["hub_id"]
            target_code = row["base64_code"]

        if not target_hub_id or not target_code:
            return {"ok": False, "error": "Missing hub_id or IR code."}

        hub = self._get_hub_row(target_hub_id)
        if not hub:
            return {"ok": False, "error": "IR Hub not found."}

        with self._hub_lock(target_hub_id):
            t0 = time.monotonic()
            try:
                ir = self._open_local_ir(hub, timeout=2.5)
                ir.send_button(target_code)
                rtt_ms = round((time.monotonic() - t0) * 1000)
                try:
                    ir.close()
                except Exception:
                    pass
            except Exception as e:
                return {"ok": False, "error": f"Local IR blast failed: {e}"}

        return {"ok": True, "transport": "local", "rtt_ms": rtt_ms}

    # ── Local Remote & Button CRUD ───────────────────────────────────────

    def create_local_remote(
        self,
        *,
        name: str,
        hub_id: str,
        room: str = "Lounge",
        category: str = "tv",
        icon: str = "remote",
    ) -> dict[str, Any]:
        clean_name = name.strip()[:50]
        if not clean_name:
            return {"ok": False, "error": "Remote name is required."}
        if not self._get_hub_row(hub_id):
            return {"ok": False, "error": "Selected IR Hub does not exist."}

        rid = f"loc_{uuid.uuid4().hex[:10]}"
        now = int(time.time())
        with self._db_lock:
            self._conn.execute(
                "INSERT INTO local_remotes (id, name, room, category, hub_id, icon, created_ts) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (rid, clean_name, room.strip()[:40] or "Lounge", category, hub_id, icon, now),
            )
            self._conn.commit()
        return {"ok": True, "id": rid}

    def delete_local_remote(self, remote_id: str) -> dict[str, Any]:
        with self._db_lock:
            self._conn.execute("DELETE FROM local_buttons WHERE remote_id=?", (remote_id,))
            self._conn.execute("DELETE FROM local_remotes WHERE id=?", (remote_id,))
            self._conn.commit()
        return {"ok": True}

    def add_local_button(
        self,
        *,
        remote_id: str,
        label: str,
        base64_code: str,
        icon: str = "",
        group_name: str = "main",
    ) -> dict[str, Any]:
        clean_label = label.strip()[:32]
        code = base64_code.strip()
        if not clean_label or not code:
            return {"ok": False, "error": "Button label and captured IR code are required."}

        bid = f"btn_{uuid.uuid4().hex[:10]}"
        now = int(time.time())
        with self._db_lock:
            exists = self._conn.execute(
                "SELECT 1 FROM local_remotes WHERE id=?", (remote_id,)
            ).fetchone()
            if not exists:
                return {"ok": False, "error": "Target remote does not exist."}
            max_ord = self._conn.execute(
                "SELECT COALESCE(MAX(sort_order), 0) FROM local_buttons WHERE remote_id=?",
                (remote_id,),
            ).fetchone()[0]
            self._conn.execute(
                """
                INSERT INTO local_buttons (id, remote_id, label, icon, group_name, base64_code, sort_order, created_ts)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (bid, remote_id, clean_label, icon[:24], group_name[:24], code, int(max_ord) + 1, now),
            )
            self._conn.commit()
        return {"ok": True, "id": bid}

    def delete_local_button(self, button_id: str) -> dict[str, Any]:
        with self._db_lock:
            self._conn.execute("DELETE FROM local_buttons WHERE id=?", (button_id,))
            self._conn.commit()
        return {"ok": True}
