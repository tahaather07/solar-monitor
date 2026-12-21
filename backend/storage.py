"""SQLite WAL storage for live 2-second telemetry and permanent hourly/daily/monthly rollups."""

from __future__ import annotations

import csv
import gzip
import io
import logging
import os
import shutil
import sqlite3
import tempfile
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

log = logging.getLogger("solar.storage")


class SolarStorage:
    def __init__(self, db_path: str, raw_retention_days: int = 7) -> None:
        self.db_path = db_path
        self.raw_retention_days = raw_retention_days
        os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        self._lock = threading.Lock()
        self._last_sample_ts: float | None = None
        self._last_prune_ts: float = 0.0
        self._last_maint_ts: float = 0.0
        self._maint_lock = threading.Lock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_db()

    def _init_db(self) -> None:
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS samples (
                    ts INTEGER PRIMARY KEY,
                    mode INTEGER,
                    pv_w REAL,
                    pv1_w REAL, pv1_v REAL, pv1_a REAL,
                    pv2_w REAL, pv2_v REAL, pv2_a REAL,
                    bat_w REAL, bat_v REAL, bat_a REAL, bat_soc INTEGER,
                    load_w REAL, load_va REAL, load_pct INTEGER,
                    out_v REAL, out_hz REAL,
                    grid_w REAL, grid_v REAL, grid_hz REAL,
                    t_inv REAL, t_dc REAL, t_pv REAL,
                    day_kwh REAL,
                    fault INTEGER, warning INTEGER,
                    rtt_ms INTEGER
                );

                CREATE TABLE IF NOT EXISTS hourly_rollups (
                    hour_ts INTEGER PRIMARY KEY,
                    pv_wh REAL DEFAULT 0,
                    load_wh REAL DEFAULT 0,
                    grid_import_wh REAL DEFAULT 0,
                    bat_charge_wh REAL DEFAULT 0,
                    bat_discharge_wh REAL DEFAULT 0,
                    peak_pv_w REAL DEFAULT 0,
                    peak_load_w REAL DEFAULT 0,
                    min_soc INTEGER,
                    max_soc INTEGER,
                    sample_count INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts INTEGER NOT NULL,
                    kind TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    title TEXT NOT NULL,
                    detail TEXT NOT NULL,
                    duration_s INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts DESC);

                CREATE TABLE IF NOT EXISTS string_hourly (
                    hour_ts INTEGER PRIMARY KEY,
                    pv1_wh REAL DEFAULT 0,
                    pv2_wh REAL DEFAULT 0,
                    peak_pv1_w REAL DEFAULT 0,
                    peak_pv2_w REAL DEFAULT 0,
                    max_pv1_v REAL DEFAULT 0,
                    max_pv2_v REAL DEFAULT 0,
                    sample_count INTEGER DEFAULT 0
                );
                """
            )
            self._conn.commit()
            self._backfill_string_hourly_if_empty()

    def _backfill_string_hourly_if_empty(self) -> None:
        """One-time backfill of permanent string_hourly table from existing raw samples."""
        cnt = self._conn.execute("SELECT COUNT(*) FROM string_hourly").fetchone()[0]
        if cnt > 0:
            return
        rows = self._conn.execute(
            "SELECT ts, pv1_w, pv1_v, pv2_w, pv2_v FROM samples WHERE pv_w > 0 ORDER BY ts ASC"
        ).fetchall()
        if len(rows) < 2:
            return
        buckets: dict[int, list[float]] = {}
        prev_ts = int(rows[0]["ts"])
        for r in rows[1:]:
            ts = int(r["ts"])
            dt = ts - prev_ts
            prev_ts = ts
            if not (0 < dt <= 30):
                continue
            dt_h = dt / 3600.0
            hr_ts = int(datetime.fromtimestamp(ts).replace(minute=0, second=0, microsecond=0).timestamp())
            p1 = max(0.0, float(r["pv1_w"] or 0.0))
            p2 = max(0.0, float(r["pv2_w"] or 0.0))
            v1 = float(r["pv1_v"] or 0.0)
            v2 = float(r["pv2_v"] or 0.0)
            acc = buckets.get(hr_ts)
            if acc is None:
                buckets[hr_ts] = [p1 * dt_h, p2 * dt_h, p1, p2, v1, v2, 1.0]
            else:
                acc[0] += p1 * dt_h
                acc[1] += p2 * dt_h
                if p1 > acc[2]:
                    acc[2] = p1
                if p2 > acc[3]:
                    acc[3] = p2
                if v1 > acc[4]:
                    acc[4] = v1
                if v2 > acc[5]:
                    acc[5] = v2
                acc[6] += 1.0
        if buckets:
            self._conn.executemany(
                """
                INSERT OR REPLACE INTO string_hourly (
                    hour_ts, pv1_wh, pv2_wh, peak_pv1_w, peak_pv2_w, max_pv1_v, max_pv2_v, sample_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [(k, v[0], v[1], v[2], v[3], v[4], v[5], int(v[6])) for k, v in buckets.items()],
            )
            self._conn.commit()

    def record_sample(self, s: dict[str, Any]) -> None:
        now = float(s.get("ts") or time.time())
        ts_int = int(now)

        # Compute elapsed integration window (clamped to avoid spikes after downtime)
        dt_sec = 0.0
        if self._last_sample_ts is not None:
            delta = now - self._last_sample_ts
            if 0.2 <= delta <= 30.0:
                dt_sec = delta
        self._last_sample_ts = now
        dt_h = dt_sec / 3600.0

        pv_w = max(0.0, float(s.get("pv_w") or 0.0))
        load_w = max(0.0, float(s.get("load_w") or 0.0))
        grid_w = max(0.0, float(s.get("grid_w") or 0.0))
        bat_w = float(s.get("bat_w") or 0.0)
        bat_chg_w = max(0.0, bat_w)
        bat_dis_w = max(0.0, -bat_w)
        soc = s.get("bat_soc")

        dt_obj = datetime.fromtimestamp(ts_int)
        hour_ts = int(dt_obj.replace(minute=0, second=0, microsecond=0).timestamp())

        with self._lock:
            self._conn.execute(
                """
                INSERT OR REPLACE INTO samples (
                    ts, mode, pv_w, pv1_w, pv1_v, pv1_a, pv2_w, pv2_v, pv2_a,
                    bat_w, bat_v, bat_a, bat_soc, load_w, load_va, load_pct,
                    out_v, out_hz, grid_w, grid_v, grid_hz,
                    t_inv, t_dc, t_pv, day_kwh, fault, warning, rtt_ms
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    ts_int, s.get("mode"), pv_w,
                    s.get("pv1_w"), s.get("pv1_v"), s.get("pv1_a"),
                    s.get("pv2_w"), s.get("pv2_v"), s.get("pv2_a"),
                    bat_w, s.get("bat_v"), s.get("bat_a"), soc,
                    load_w, s.get("load_va"), s.get("load_pct"),
                    s.get("out_v"), s.get("out_hz"),
                    grid_w, s.get("grid_v"), s.get("grid_hz"),
                    s.get("t_inv"), s.get("t_dc"), s.get("t_pv"),
                    s.get("day_kwh"), s.get("fault"), s.get("warning"),
                    s.get("rtt_ms"),
                ),
            )

            self._conn.execute(
                """
                INSERT INTO hourly_rollups (
                    hour_ts, pv_wh, load_wh, grid_import_wh, bat_charge_wh, bat_discharge_wh,
                    peak_pv_w, peak_load_w, min_soc, max_soc, sample_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                ON CONFLICT(hour_ts) DO UPDATE SET
                    pv_wh = pv_wh + excluded.pv_wh,
                    load_wh = load_wh + excluded.load_wh,
                    grid_import_wh = grid_import_wh + excluded.grid_import_wh,
                    bat_charge_wh = bat_charge_wh + excluded.bat_charge_wh,
                    bat_discharge_wh = bat_discharge_wh + excluded.bat_discharge_wh,
                    peak_pv_w = MAX(peak_pv_w, excluded.peak_pv_w),
                    peak_load_w = MAX(peak_load_w, excluded.peak_load_w),
                    min_soc = CASE
                        WHEN min_soc IS NULL THEN excluded.min_soc
                        WHEN excluded.min_soc IS NULL THEN min_soc
                        ELSE MIN(min_soc, excluded.min_soc) END,
                    max_soc = CASE
                        WHEN max_soc IS NULL THEN excluded.max_soc
                        WHEN excluded.max_soc IS NULL THEN max_soc
                        ELSE MAX(max_soc, excluded.max_soc) END,
                    sample_count = sample_count + 1
                """,
                (
                    hour_ts,
                    pv_w * dt_h,
                    load_w * dt_h,
                    grid_w * dt_h,
                    bat_chg_w * dt_h,
                    bat_dis_w * dt_h,
                    pv_w,
                    load_w,
                    soc,
                    soc,
                ),
            )

            pv1_w = max(0.0, float(s.get("pv1_w") or 0.0))
            pv2_w = max(0.0, float(s.get("pv2_w") or 0.0))
            pv1_v = max(0.0, float(s.get("pv1_v") or 0.0))
            pv2_v = max(0.0, float(s.get("pv2_v") or 0.0))
            if pv1_w > 0 or pv2_w > 0:
                self._conn.execute(
                    """
                    INSERT INTO string_hourly (
                        hour_ts, pv1_wh, pv2_wh, peak_pv1_w, peak_pv2_w, max_pv1_v, max_pv2_v, sample_count
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
                    ON CONFLICT(hour_ts) DO UPDATE SET
                        pv1_wh = pv1_wh + excluded.pv1_wh,
                        pv2_wh = pv2_wh + excluded.pv2_wh,
                        peak_pv1_w = MAX(peak_pv1_w, excluded.peak_pv1_w),
                        peak_pv2_w = MAX(peak_pv2_w, excluded.peak_pv2_w),
                        max_pv1_v = MAX(max_pv1_v, excluded.max_pv1_v),
                        max_pv2_v = MAX(max_pv2_v, excluded.max_pv2_v),
                        sample_count = sample_count + 1
                    """,
                    (hour_ts, pv1_w * dt_h, pv2_w * dt_h, pv1_w, pv2_w, pv1_v, pv2_v),
                )

            # Prune old raw samples once per hour
            if now - self._last_prune_ts > 3600:
                cutoff = int(now - self.raw_retention_days * 86400)
                self._conn.execute("DELETE FROM samples WHERE ts < ?", (cutoff,))
                self._last_prune_ts = now

            self._conn.commit()

    def record_event(
        self,
        ts: int,
        kind: str,
        severity: str,
        title: str,
        detail: str,
        duration_s: int | None = None,
    ) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO events (ts, kind, severity, title, detail, duration_s) VALUES (?, ?, ?, ?, ?, ?)",
                (int(ts), kind, severity, title, detail, duration_s),
            )
            self._conn.commit()

    def recent_events(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, ts, kind, severity, title, detail, duration_s FROM events ORDER BY ts DESC, id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def recent_samples(self, limit: int = 60) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM samples ORDER BY ts DESC LIMIT ?", (limit,)
            ).fetchall()
        return [dict(r) for r in reversed(rows)]

    def rolling_avg_power(self, window_sec: int = 900) -> dict[str, float | None]:
        """Return smoothed average battery/load/pv watts over the last `window_sec`."""
        cutoff = int(time.time()) - window_sec
        with self._lock:
            row = self._conn.execute(
                """
                SELECT AVG(bat_w), AVG(load_w), AVG(pv_w), COUNT(*)
                FROM samples WHERE ts >= ?
                """,
                (cutoff,),
            ).fetchone()
        if not row or not row[3]:
            return {"bat_w": None, "load_w": None, "pv_w": None, "count": 0}
        return {
            "bat_w": round(float(row[0]), 1) if row[0] is not None else None,
            "load_w": round(float(row[1]), 1) if row[1] is not None else None,
            "pv_w": round(float(row[2]), 1) if row[2] is not None else None,
            "count": int(row[3]),
        }

    def get_today_overview(self) -> dict[str, Any]:
        """Return today's full kWh breakdown + 24 hourly buckets for the Overview page."""
        h = self.get_history("day")
        return {
            "date": h["subtitle"],
            "summary": h["summary"],
            "hours": h["buckets"],
        }

    def db_stats(self) -> dict[str, Any]:
        with self._lock:
            samples_n = self._conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0]
            hours_n = self._conn.execute("SELECT COUNT(*) FROM hourly_rollups").fetchone()[0]
        size = os.path.getsize(self.db_path) if os.path.exists(self.db_path) else 0
        latest_backup = self._latest_backup_info()
        return {
            "size_bytes": size,
            "samples": samples_n,
            "hours": hours_n,
            "last_backup": latest_backup,
        }

    def _backup_dir(self) -> Path:
        return Path(os.path.abspath(self.db_path)).parent / "backups"

    def _latest_backup_info(self) -> dict[str, Any] | None:
        bdir = self._backup_dir()
        if not bdir.is_dir():
            return None
        try:
            files = sorted(bdir.glob("solar-*.db.gz"), key=lambda p: p.stat().st_mtime, reverse=True)
            if not files:
                return None
            st = files[0].stat()
            return {
                "file": files[0].name,
                "size_bytes": st.st_size,
                "ts": int(st.st_mtime),
                "count": len(files),
            }
        except OSError:
            return None

    def maybe_run_maintenance(self, *, min_interval_s: float = 86400.0, keep_backups: int = 7) -> bool:
        """Run safe non-blocking WAL maintenance + daily chunked gzip SQLite backup.

        Uses a separate connection with `backup(pages=50, sleep=0.05)` so live telemetry
        writes are never blocked or stalled. Keeps only the last `keep_backups` daily files.
        """
        now = time.time()
        if now - self._last_maint_ts < min_interval_s:
            return False
        if not self._maint_lock.acquire(blocking=False):
            return False
        try:
            if time.time() - self._last_maint_ts < min_interval_s:
                return False

            # 1. Gentle non-blocking WAL checkpoint + query planner optimize
            try:
                with self._lock:
                    self._conn.execute("PRAGMA wal_checkpoint(PASSIVE);")
                    self._conn.execute("PRAGMA optimize;")
            except Exception as e:
                log.debug("SQLite maintenance pragma skipped: %s", e)

            # 2. Online chunked daily backup compressed to gzip
            bdir = self._backup_dir()
            bdir.mkdir(parents=True, exist_ok=True)
            day_tag = datetime.now().strftime("%Y-%m-%d")
            target_gz = bdir / f"solar-{day_tag}.db.gz"
            if not target_gz.exists() and os.path.exists(self.db_path):
                tmp_db_path = None
                tmp_gz_path = None
                try:
                    fd, tmp_db_path = tempfile.mkstemp(prefix="solar-bak-", suffix=".db", dir=str(bdir))
                    os.close(fd)
                    src = sqlite3.connect(self.db_path, timeout=5.0)
                    dst = sqlite3.connect(tmp_db_path)
                    try:
                        # Copy 50 pages at a time with 50ms yield so live writes never wait
                        src.backup(dst, pages=50, sleep=0.05)
                    finally:
                        dst.close()
                        src.close()

                    tmp_gz_path = bdir / f".solar-{day_tag}.db.gz.tmp"
                    with open(tmp_db_path, "rb") as f_in, gzip.open(tmp_gz_path, "wb", compresslevel=6) as f_out:
                        shutil.copyfileobj(f_in, f_out, length=256 * 1024)
                    os.replace(tmp_gz_path, target_gz)
                    log.info("Created daily SQLite backup: %s (%.2f MB)", target_gz.name, target_gz.stat().st_size / 1048576.0)

                    # Rotate old backups, keeping newest `keep_backups`
                    existing = sorted(bdir.glob("solar-*.db.gz"), key=lambda p: p.name, reverse=True)
                    for old in existing[keep_backups:]:
                        try:
                            old.unlink()
                        except OSError:
                            pass
                except Exception as e:
                    log.warning("Daily SQLite backup skipped: %s", e)
                finally:
                    if tmp_db_path and os.path.exists(tmp_db_path):
                        try:
                            os.unlink(tmp_db_path)
                        except OSError:
                            pass
                    if tmp_gz_path and os.path.exists(tmp_gz_path):
                        try:
                            os.unlink(tmp_gz_path)
                        except OSError:
                            pass

            self._last_maint_ts = time.time()
            return True
        finally:
            self._maint_lock.release()

    def get_daily_pv_history(self, days: int = 21) -> dict[str, dict[str, float]]:
        """Return actual daily PV kWh and peak PV W from permanent hourly_rollups for calibration."""
        days = max(1, min(90, int(days)))
        cutoff = int((datetime.now() - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT hour_ts, pv_wh, peak_pv_w, sample_count
                FROM hourly_rollups
                WHERE hour_ts >= ?
                ORDER BY hour_ts ASC
                """,
                (cutoff,),
            ).fetchall()
        out: dict[str, dict[str, float]] = {}
        for r in rows:
            dt = datetime.fromtimestamp(int(r["hour_ts"]))
            d_key = dt.strftime("%Y-%m-%d")
            acc = out.setdefault(d_key, {"pv_kwh": 0.0, "peak_pv_w": 0.0, "midday_kwh": 0.0, "hours": 0.0})
            pv_kwh = max(0.0, float(r["pv_wh"] or 0.0)) / 1000.0
            acc["pv_kwh"] += pv_kwh
            acc["peak_pv_w"] = max(acc["peak_pv_w"], float(r["peak_pv_w"] or 0.0))
            if 10 <= dt.hour <= 14:
                acc["midday_kwh"] += pv_kwh
            if (r["sample_count"] or 0) >= 10:
                acc["hours"] += 1.0
        for acc in out.values():
            acc["pv_kwh"] = round(acc["pv_kwh"], 2)
            acc["peak_pv_w"] = round(acc["peak_pv_w"], 1)
            acc["midday_kwh"] = round(acc["midday_kwh"], 2)
        return out

    def get_history(self, range_kind: str = "day", date_str: str | None = None) -> dict[str, Any]:
        now = datetime.now()
        try:
            anchor = datetime.strptime(date_str, "%Y-%m-%d") if date_str else now
        except ValueError:
            anchor = now

        buckets: list[dict[str, Any]] = []
        title = ""
        subtitle = ""
        unit = "kWh"

        with self._lock:
            if range_kind == "day":
                start = anchor.replace(hour=0, minute=0, second=0, microsecond=0)
                end = start + timedelta(days=1)
                rows = self._conn.execute(
                    "SELECT * FROM hourly_rollups WHERE hour_ts >= ? AND hour_ts < ? ORDER BY hour_ts",
                    (int(start.timestamp()), int(end.timestamp())),
                ).fetchall()
                by_hour = {datetime.fromtimestamp(r["hour_ts"]).hour: dict(r) for r in rows}
                for h in range(24):
                    r = by_hour.get(h, {})
                    buckets.append(
                        {
                            "label": f"{h:02d}",
                            "pv": round((r.get("pv_wh") or 0.0) / 1000.0, 3),
                            "load": round((r.get("load_wh") or 0.0) / 1000.0, 3),
                            "grid": round((r.get("grid_import_wh") or 0.0) / 1000.0, 3),
                            "bat_chg": round((r.get("bat_charge_wh") or 0.0) / 1000.0, 3),
                            "bat_dis": round((r.get("bat_discharge_wh") or 0.0) / 1000.0, 3),
                            "peak_pv": round(r.get("peak_pv_w") or 0.0, 1),
                            "peak_load": round(r.get("peak_load_w") or 0.0, 1),
                            "min_soc": r.get("min_soc"),
                            "max_soc": r.get("max_soc"),
                        }
                    )
                title = "Hourly Energy — Solar vs Load (kWh)"
                subtitle = start.strftime("%b %d, %Y")

            elif range_kind == "month":
                start = anchor.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
                if start.month == 12:
                    end = start.replace(year=start.year + 1, month=1)
                else:
                    end = start.replace(month=start.month + 1)
                days_in_month = (end - start).days
                rows = self._conn.execute(
                    "SELECT * FROM hourly_rollups WHERE hour_ts >= ? AND hour_ts < ? ORDER BY hour_ts",
                    (int(start.timestamp()), int(end.timestamp())),
                ).fetchall()
                by_day: dict[int, dict[str, Any]] = {}
                for r in rows:
                    d = datetime.fromtimestamp(r["hour_ts"]).day
                    acc = by_day.setdefault(
                        d,
                        {"pv_wh": 0.0, "load_wh": 0.0, "grid_wh": 0.0, "chg_wh": 0.0, "dis_wh": 0.0, "peak_pv": 0.0, "peak_load": 0.0, "min_soc": None, "max_soc": None},
                    )
                    acc["pv_wh"] += r["pv_wh"] or 0.0
                    acc["load_wh"] += r["load_wh"] or 0.0
                    acc["grid_wh"] += r["grid_import_wh"] or 0.0
                    acc["chg_wh"] += r["bat_charge_wh"] or 0.0
                    acc["dis_wh"] += r["bat_discharge_wh"] or 0.0
                    acc["peak_pv"] = max(acc["peak_pv"], r["peak_pv_w"] or 0.0)
                    acc["peak_load"] = max(acc["peak_load"], r["peak_load_w"] or 0.0)
                    if r["min_soc"] is not None:
                        acc["min_soc"] = r["min_soc"] if acc["min_soc"] is None else min(acc["min_soc"], r["min_soc"])
                    if r["max_soc"] is not None:
                        acc["max_soc"] = r["max_soc"] if acc["max_soc"] is None else max(acc["max_soc"], r["max_soc"])

                for d in range(1, days_in_month + 1):
                    r = by_day.get(d, {})
                    buckets.append(
                        {
                            "label": str(d),
                            "pv": round((r.get("pv_wh") or 0.0) / 1000.0, 2),
                            "load": round((r.get("load_wh") or 0.0) / 1000.0, 2),
                            "grid": round((r.get("grid_wh") or 0.0) / 1000.0, 2),
                            "bat_chg": round((r.get("chg_wh") or 0.0) / 1000.0, 2),
                            "bat_dis": round((r.get("dis_wh") or 0.0) / 1000.0, 2),
                            "peak_pv": round(r.get("peak_pv") or 0.0, 1),
                            "peak_load": round(r.get("peak_load") or 0.0, 1),
                            "min_soc": r.get("min_soc"),
                            "max_soc": r.get("max_soc"),
                        }
                    )
                title = f"Daily Yield vs Load — {start.strftime('%B %Y')} (kWh)"
                subtitle = start.strftime("%B %Y")

            elif range_kind == "year":
                start = anchor.replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0)
                end = start.replace(year=start.year + 1)
                rows = self._conn.execute(
                    "SELECT * FROM hourly_rollups WHERE hour_ts >= ? AND hour_ts < ? ORDER BY hour_ts",
                    (int(start.timestamp()), int(end.timestamp())),
                ).fetchall()
                by_mo: dict[int, dict[str, Any]] = {}
                for r in rows:
                    m = datetime.fromtimestamp(r["hour_ts"]).month
                    acc = by_mo.setdefault(
                        m,
                        {"pv_wh": 0.0, "load_wh": 0.0, "grid_wh": 0.0, "chg_wh": 0.0, "dis_wh": 0.0, "peak_pv": 0.0, "peak_load": 0.0, "min_soc": None, "max_soc": None},
                    )
                    acc["pv_wh"] += r["pv_wh"] or 0.0
                    acc["load_wh"] += r["load_wh"] or 0.0
                    acc["grid_wh"] += r["grid_import_wh"] or 0.0
                    acc["chg_wh"] += r["bat_charge_wh"] or 0.0
                    acc["dis_wh"] += r["bat_discharge_wh"] or 0.0
                    acc["peak_pv"] = max(acc["peak_pv"], r["peak_pv_w"] or 0.0)
                    acc["peak_load"] = max(acc["peak_load"], r["peak_load_w"] or 0.0)
                    if r["min_soc"] is not None:
                        acc["min_soc"] = r["min_soc"] if acc["min_soc"] is None else min(acc["min_soc"], r["min_soc"])
                    if r["max_soc"] is not None:
                        acc["max_soc"] = r["max_soc"] if acc["max_soc"] is None else max(acc["max_soc"], r["max_soc"])

                months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
                for m in range(1, 13):
                    r = by_mo.get(m, {})
                    buckets.append(
                        {
                            "label": months[m - 1],
                            "pv": round((r.get("pv_wh") or 0.0) / 1000.0, 2),
                            "load": round((r.get("load_wh") or 0.0) / 1000.0, 2),
                            "grid": round((r.get("grid_wh") or 0.0) / 1000.0, 2),
                            "bat_chg": round((r.get("chg_wh") or 0.0) / 1000.0, 2),
                            "bat_dis": round((r.get("dis_wh") or 0.0) / 1000.0, 2),
                            "peak_pv": round(r.get("peak_pv") or 0.0, 1),
                            "peak_load": round(r.get("peak_load") or 0.0, 1),
                            "min_soc": r.get("min_soc"),
                            "max_soc": r.get("max_soc"),
                        }
                    )
                title = f"Monthly Production vs Load — {start.year} (kWh)"
                subtitle = f"Year {start.year}"

            else:  # total
                rows = self._conn.execute("SELECT * FROM hourly_rollups ORDER BY hour_ts").fetchall()
                by_yr: dict[int, dict[str, Any]] = {}
                for r in rows:
                    y = datetime.fromtimestamp(r["hour_ts"]).year
                    acc = by_yr.setdefault(
                        y,
                        {"pv_wh": 0.0, "load_wh": 0.0, "grid_wh": 0.0, "chg_wh": 0.0, "dis_wh": 0.0, "peak_pv": 0.0, "min_soc": None, "max_soc": None},
                    )
                    acc["pv_wh"] += r["pv_wh"] or 0.0
                    acc["load_wh"] += r["load_wh"] or 0.0
                    acc["grid_wh"] += r["grid_import_wh"] or 0.0
                    acc["chg_wh"] += r["bat_charge_wh"] or 0.0
                    acc["dis_wh"] += r["bat_discharge_wh"] or 0.0
                    acc["peak_pv"] = max(acc["peak_pv"], r["peak_pv_w"] or 0.0)
                    if r["min_soc"] is not None:
                        acc["min_soc"] = r["min_soc"] if acc["min_soc"] is None else min(acc["min_soc"], r["min_soc"])
                    if r["max_soc"] is not None:
                        acc["max_soc"] = r["max_soc"] if acc["max_soc"] is None else max(acc["max_soc"], r["max_soc"])

                years = sorted(by_yr.keys()) or [now.year]
                for y in years:
                    r = by_yr.get(y, {})
                    buckets.append(
                        {
                            "label": str(y),
                            "pv": round((r.get("pv_wh") or 0.0) / 1000.0, 2),
                            "load": round((r.get("load_wh") or 0.0) / 1000.0, 2),
                            "grid": round((r.get("grid_wh") or 0.0) / 1000.0, 2),
                            "bat_chg": round((r.get("chg_wh") or 0.0) / 1000.0, 2),
                            "bat_dis": round((r.get("dis_wh") or 0.0) / 1000.0, 2),
                            "peak_pv": round(r.get("peak_pv") or 0.0, 1),
                            "min_soc": r.get("min_soc"),
                            "max_soc": r.get("max_soc"),
                        }
                    )
                title = "All-Time Annual Totals (kWh)"
                subtitle = "Lifetime Archive"

        total_pv = round(sum(b["pv"] for b in buckets), 3)
        total_load = round(sum(b["load"] for b in buckets), 3)
        total_grid = round(sum(b["grid"] for b in buckets), 3)
        total_chg = round(sum(b["bat_chg"] for b in buckets), 3)
        total_dis = round(sum(b["bat_dis"] for b in buckets), 3)
        peak_pv = round(max((b["peak_pv"] for b in buckets), default=0.0), 1)
        peak_load = round(max((b.get("peak_load", 0.0) for b in buckets), default=0.0), 1)
        active_buckets = [b for b in buckets if (b["pv"] > 0 or b["load"] > 0)]
        best_pv_bucket = max(buckets, key=lambda b: b["pv"], default=None)
        avg_load_bucket = round(total_load / max(1, len(active_buckets)), 2) if active_buckets else 0.0
        min_socs = [b["min_soc"] for b in buckets if b["min_soc"] is not None]
        max_socs = [b["max_soc"] for b in buckets if b["max_soc"] is not None]

        if total_load > 0.001:
            grid_pct = min(100.0, round((total_grid / total_load) * 100.0, 1))
            self_pct = round(max(0.0, 100.0 - grid_pct), 1)
            bat_share = min(self_pct, round((total_dis / total_load) * 100.0, 1))
            pv_share = round(max(0.0, self_pct - bat_share), 1)
        else:
            grid_pct, self_pct, bat_share, pv_share = 0.0, 100.0, 0.0, 100.0

        return {
            "range": range_kind,
            "title": title,
            "subtitle": subtitle,
            "unit": unit,
            "buckets": buckets,
            "summary": {
                "pv_kwh": total_pv,
                "load_kwh": total_load,
                "grid_kwh": total_grid,
                "bat_charge_kwh": total_chg,
                "bat_discharge_kwh": total_dis,
                "peak_pv_w": peak_pv,
                "peak_load_w": peak_load,
                "avg_load_kwh": avg_load_bucket,
                "best_label": best_pv_bucket["label"] if best_pv_bucket and best_pv_bucket["pv"] > 0 else None,
                "best_pv_kwh": round(best_pv_bucket["pv"], 2) if best_pv_bucket else 0.0,
                "self_powered_pct": self_pct,
                "grid_pct": grid_pct,
                "direct_solar_pct": pv_share,
                "battery_pct": bat_share,
                "min_soc": min(min_socs) if min_socs else None,
                "max_soc": max(max_socs) if max_socs else None,
            },
        }

    def get_zoom_series(
        self,
        range_kind: str = "day",
        date_str: str | None = None,
        step_s: int = 900,
    ) -> dict[str, Any]:
        """Return higher-resolution timeline buckets for pinch-to-zoom LOD.
        - range_kind='day': step_s in {900 (15m), 300 (5m), 60 (1m)} from raw 2s `samples`
          spanning the full 24h day so focal scroll position never jumps on resolution switch.
        - range_kind='month': step_s in {21600 (6h), 7200 (2h)} from permanent `hourly_rollups`.
        """
        now = datetime.now()
        try:
            anchor = datetime.strptime(date_str, "%Y-%m-%d") if date_str else now
        except ValueError:
            anchor = now

        if range_kind == "day":
            if step_s not in (900, 300, 60):
                step_s = 900
            start = anchor.replace(hour=0, minute=0, second=0, microsecond=0)
            start_ts = int(start.timestamp())
            end_ts = int((start + timedelta(days=1)).timestamp())
            n_slots = 86400 // step_s

            with self._lock:
                raw_rows = self._conn.execute(
                    """
                    SELECT
                        CAST((ts - ?) / ? AS INTEGER) AS slot,
                        AVG(pv_w) AS pv_w,
                        AVG(load_w) AS load_w,
                        AVG(grid_w) AS grid_w,
                        AVG(CASE WHEN bat_w > 0 THEN bat_w ELSE 0 END) AS bat_chg_w,
                        AVG(CASE WHEN bat_w < 0 THEN -bat_w ELSE 0 END) AS bat_dis_w,
                        AVG(bat_soc) AS soc
                    FROM samples
                    WHERE ts >= ? AND ts < ?
                    GROUP BY slot
                    ORDER BY slot
                    """,
                    (start_ts, step_s, start_ts, end_ts),
                ).fetchall()
                hr_rows = self._conn.execute(
                    "SELECT * FROM hourly_rollups WHERE hour_ts >= ? AND hour_ts < ? ORDER BY hour_ts",
                    (start_ts, end_ts),
                ).fetchall()

            if not raw_rows:
                return {"ok": True, "has_raw": False, "step_s": 3600, "unit": "kWh", "buckets": []}

            by_slot = {int(r["slot"]): r for r in raw_rows}
            by_hour = {datetime.fromtimestamp(r["hour_ts"]).hour: dict(r) for r in hr_rows}
            is_today = start.date() == now.date()

            buckets: list[dict[str, Any]] = []
            for slot in range(n_slots):
                slot_dt = start + timedelta(seconds=slot * step_s)
                lbl = slot_dt.strftime("%H:%M")
                r = by_slot.get(slot)
                if r is not None:
                    buckets.append(
                        {
                            "label": lbl,
                            "pv": round(max(0.0, float(r["pv_w"] or 0.0)) / 1000.0, 3),
                            "load": round(max(0.0, float(r["load_w"] or 0.0)) / 1000.0, 3),
                            "grid": round(max(0.0, float(r["grid_w"] or 0.0)) / 1000.0, 3),
                            "bat_chg": round(max(0.0, float(r["bat_chg_w"] or 0.0)) / 1000.0, 3),
                            "bat_dis": round(max(0.0, float(r["bat_dis_w"] or 0.0)) / 1000.0, 3),
                            "soc": round(float(r["soc"])) if r["soc"] is not None else None,
                        }
                    )
                elif is_today and slot_dt > now:
                    buckets.append(
                        {
                            "label": lbl,
                            "pv": None,
                            "load": None,
                            "grid": None,
                            "bat_chg": None,
                            "bat_dis": None,
                            "soc": None,
                        }
                    )
                else:
                    hr = by_hour.get(slot_dt.hour)
                    if hr:
                        soc_v = None
                        if hr.get("min_soc") is not None and hr.get("max_soc") is not None:
                            soc_v = round((hr["min_soc"] + hr["max_soc"]) / 2.0)
                        buckets.append(
                            {
                                "label": lbl,
                                "pv": round((hr.get("pv_wh") or 0.0) / 1000.0, 3),
                                "load": round((hr.get("load_wh") or 0.0) / 1000.0, 3),
                                "grid": round((hr.get("grid_import_wh") or 0.0) / 1000.0, 3),
                                "bat_chg": round((hr.get("bat_charge_wh") or 0.0) / 1000.0, 3),
                                "bat_dis": round((hr.get("bat_discharge_wh") or 0.0) / 1000.0, 3),
                                "soc": soc_v,
                            }
                        )
                    else:
                        buckets.append(
                            {
                                "label": lbl,
                                "pv": 0.0,
                                "load": 0.0,
                                "grid": 0.0,
                                "bat_chg": 0.0,
                                "bat_dis": 0.0,
                                "soc": None,
                            }
                        )

            return {"ok": True, "has_raw": True, "step_s": step_s, "unit": "kW", "buckets": buckets}

        if range_kind == "month":
            step_h = 2 if step_s <= 7200 else 6
            start = anchor.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
            end = start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)
            start_ts = int(start.timestamp())
            end_ts = int(end.timestamp())
            step_sec = step_h * 3600

            with self._lock:
                rows = self._conn.execute(
                    "SELECT * FROM hourly_rollups WHERE hour_ts >= ? AND hour_ts < ? ORDER BY hour_ts",
                    (start_ts, end_ts),
                ).fetchall()

            by_slot: dict[int, dict[str, Any]] = {}
            for r in rows:
                s_idx = int((r["hour_ts"] - start_ts) // step_sec)
                acc = by_slot.setdefault(
                    s_idx,
                    {"pv": 0.0, "load": 0.0, "grid": 0.0, "chg": 0.0, "dis": 0.0, "socs": []},
                )
                acc["pv"] += (r["pv_wh"] or 0.0) / 1000.0
                acc["load"] += (r["load_wh"] or 0.0) / 1000.0
                acc["grid"] += (r["grid_import_wh"] or 0.0) / 1000.0
                acc["chg"] += (r["bat_charge_wh"] or 0.0) / 1000.0
                acc["dis"] += (r["bat_discharge_wh"] or 0.0) / 1000.0
                if r["min_soc"] is not None and r["max_soc"] is not None:
                    acc["socs"].append((r["min_soc"] + r["max_soc"]) / 2.0)

            n_slots = int((end_ts - start_ts) // step_sec)
            buckets = []
            for s_idx in range(n_slots):
                dt = start + timedelta(seconds=s_idx * step_sec)
                acc = by_slot.get(s_idx)
                lbl = dt.strftime("%d %H:00")
                if acc:
                    soc_avg = round(sum(acc["socs"]) / len(acc["socs"])) if acc["socs"] else None
                    buckets.append(
                        {
                            "label": lbl,
                            "pv": round(acc["pv"], 2),
                            "load": round(acc["load"], 2),
                            "grid": round(acc["grid"], 2),
                            "bat_chg": round(acc["chg"], 2),
                            "bat_dis": round(acc["dis"], 2),
                            "soc": soc_avg,
                        }
                    )
                else:
                    buckets.append({"label": lbl, "pv": 0.0, "load": 0.0, "grid": 0.0, "bat_chg": 0.0, "bat_dis": 0.0, "soc": None})

            return {"ok": True, "has_raw": True, "step_s": step_sec, "unit": "kWh", "buckets": buckets}

        return {"ok": True, "has_raw": False, "step_s": 3600, "unit": "kWh", "buckets": []}

    def get_load_planner_profile(self, days: int = 7, spike_max_min: int = 10) -> dict[str, Any]:
        """Compute spike-filtered 24-hour baseline load profile from recent 2s samples & hourly rollups.

        Removes brief high-load bursts (e.g. 5-10 min water motor, microwave, kettle, iron spikes)
        using a centered 31-minute local rolling median so sustained habits (ACs, night baseline)
        are preserved while short spikes do not inflate overnight energy budgets.
        """
        days = max(1, min(60, int(days)))
        spike_max_min = max(2, min(30, int(spike_max_min)))
        now_ts = int(time.time())
        cutoff_ts = now_ts - days * 86400

        def _percentile(vals: list[float], p: float) -> float:
            if not vals:
                return 0.0
            s = sorted(vals)
            if len(s) == 1:
                return float(s[0])
            idx = (len(s) - 1) * p
            lo = int(idx)
            hi = min(len(s) - 1, lo + 1)
            frac = idx - lo
            return float(s[lo] + (s[hi] - s[lo]) * frac)

        # 1. Pull 1-minute aggregated raw samples (covers up to raw_retention_days, typically 7d)
        with self._lock:
            min_rows = self._conn.execute(
                """
                SELECT CAST(ts / 60 AS INTEGER) AS min_ts,
                       AVG(load_w) AS avg_w,
                       MAX(load_w) AS max_w
                FROM samples
                WHERE ts >= ? AND load_w IS NOT NULL AND load_w >= 0
                GROUP BY min_ts
                ORDER BY min_ts ASC
                """,
                (cutoff_ts,),
            ).fetchall()

            rollup_rows = self._conn.execute(
                """
                SELECT hour_ts, load_wh, sample_count
                FROM hourly_rollups
                WHERE hour_ts >= ? AND sample_count >= 15
                ORDER BY hour_ts ASC
                """,
                (cutoff_ts,),
            ).fetchall()

        n = len(min_rows)
        min_ts_list = [int(r["min_ts"]) for r in min_rows]
        avg_w_list = [float(r["avg_w"] or 0.0) for r in min_rows]
        max_w_list = [float(r["max_w"] or 0.0) for r in min_rows]

        # 2. Compute centered local baseline (±15 min window) to flag brief bursts
        local_base = [0.0] * n
        flagged = [False] * n
        half_win = 15

        for i in range(n):
            t_cur = min_ts_list[i]
            lo_idx = max(0, i - half_win)
            hi_idx = min(n, i + half_win + 1)
            neighbors = [
                avg_w_list[j]
                for j in range(lo_idx, hi_idx)
                if abs(min_ts_list[j] - t_cur) <= 20
            ]
            med = _percentile(neighbors, 0.5) if neighbors else avg_w_list[i]
            local_base[i] = med
            # Flag as elevated burst if >45% above local baseline AND at least +500W jump
            if avg_w_list[i] > max(med * 1.45, med + 500.0):
                flagged[i] = True

        # 3. Group contiguous elevated minutes; exclude runs <= spike_max_min minutes
        is_excluded_spike = [False] * n
        detected_spikes: list[dict[str, Any]] = []
        i = 0
        while i < n:
            if not flagged[i]:
                i += 1
                continue
            j = i
            while j + 1 < n and flagged[j + 1] and (min_ts_list[j + 1] - min_ts_list[j]) <= 2:
                j += 1
            dur_min = max(1, (min_ts_list[j] - min_ts_list[i]) + 1)
            if dur_min <= spike_max_min:
                peak_w = max(max_w_list[k] for k in range(i, j + 1))
                base_w = sum(local_base[k] for k in range(i, j + 1)) / (j - i + 1)
                extra_w = max(0.0, peak_w - base_w)
                for k in range(i, j + 1):
                    is_excluded_spike[k] = True
                if extra_w >= 500.0:
                    detected_spikes.append(
                        {
                            "ts": min_ts_list[i] * 60,
                            "duration_min": dur_min,
                            "peak_w": round(peak_w),
                            "baseline_w": round(base_w),
                            "extra_w": round(extra_w),
                        }
                    )
            i = j + 1

        # 4. Aggregate clean vs raw minutes by (day_str, hour)
        clean_by_day_hr: dict[tuple[str, int], list[float]] = {}
        raw_by_day_hr: dict[tuple[str, int], list[float]] = {}
        raw_days_seen: set[str] = set()

        for idx in range(n):
            dt = datetime.fromtimestamp(min_ts_list[idx] * 60)
            d_key = dt.strftime("%Y-%m-%d")
            hr = dt.hour
            raw_days_seen.add(d_key)
            raw_by_day_hr.setdefault((d_key, hr), []).append(avg_w_list[idx])
            if not is_excluded_spike[idx]:
                clean_by_day_hr.setdefault((d_key, hr), []).append(avg_w_list[idx])

        # Merge hourly_rollups for older days (e.g. 30-day Month window beyond 7-day raw retention)
        clean_per_hour: dict[int, list[float]] = {h: [] for h in range(24)}
        raw_per_hour: dict[int, list[float]] = {h: [] for h in range(24)}
        all_days_seen: set[str] = set(raw_days_seen)

        for (d_key, hr), vals in clean_by_day_hr.items():
            if vals:
                clean_per_hour[hr].append(sum(vals) / len(vals))
        for (d_key, hr), vals in raw_by_day_hr.items():
            if vals:
                raw_per_hour[hr].append(sum(vals) / len(vals))

        for r in rollup_rows:
            dt = datetime.fromtimestamp(int(r["hour_ts"]))
            d_key = dt.strftime("%Y-%m-%d")
            hr = dt.hour
            all_days_seen.add(d_key)
            # Only pull from rollups when raw minute data wasn't already recorded for that (day, hour)
            if (d_key, hr) not in raw_by_day_hr:
                w_est = max(0.0, float(r["load_wh"] or 0.0))
                if w_est > 0:
                    clean_per_hour[hr].append(w_est)
                    raw_per_hour[hr].append(w_est)

        # Fallback overall median in case any individual hour has 0 samples yet
        all_clean_vals = [v for vals in clean_per_hour.values() for v in vals]
        global_fallback_w = _percentile(all_clean_vals, 0.5) if all_clean_vals else 0.0

        hourly_profile: list[dict[str, Any]] = []
        total_bias_w = 0.0
        bias_hours = 0

        for hr in range(24):
            c_vals = clean_per_hour[hr]
            r_vals = raw_per_hour[hr]
            if c_vals:
                # For 30-day windows with rollups, median naturally dampens outlier days
                med_w = _percentile(c_vals, 0.5)
                mean_w = sum(c_vals) / len(c_vals)
                base_w = 0.55 * med_w + 0.45 * mean_w
                raw_w = sum(r_vals) / len(r_vals) if r_vals else base_w
                p25_w = _percentile(c_vals, 0.25)
                p75_w = _percentile(c_vals, 0.75)
                total_bias_w += max(0.0, raw_w - base_w)
                bias_hours += 1
            else:
                base_w = global_fallback_w
                raw_w = global_fallback_w
                p25_w = global_fallback_w * 0.85
                p75_w = global_fallback_w * 1.15

            hourly_profile.append(
                {
                    "hour": hr,
                    "baseline_w": round(base_w),
                    "raw_avg_w": round(raw_w),
                    "p25_w": round(p25_w),
                    "p75_w": round(p75_w),
                    "sample_days": len(c_vals),
                }
            )

        detected_spikes.sort(key=lambda x: x["ts"], reverse=True)

        return {
            "ok": True,
            "window_days": days,
            "spike_max_min": spike_max_min,
            "days_with_data": len(all_days_seen),
            "raw_minutes_analyzed": n,
            "spikes_filtered_count": len(detected_spikes),
            "avg_bias_removed_w": round(total_bias_w / max(1, bias_hours)),
            "hourly_profile": hourly_profile,
            "recent_spikes": detected_spikes[:18],
        }

    def get_battery_health_diagnostics(self, nominal_kwh: float = 10.0) -> dict[str, Any]:
        """Physics-grounded LiFePO4 battery health, real capacity, DCIR, and closed-loop RTE diagnostics.

        Algorithms:
        1. DC Internal Resistance (DCIR): Step-load dV/dI median across |dI| >= 12A transitions (dt <= 6s, same SOC).
        2. Effective Capacity: Zig-zag 3%-hysteresis monotonic SOC leg extraction + trapezoidal Wh/Ah integration +
           Ordinary Least Squares (OLS) regression of E(t) vs SOC(t) filtered for high SNR (|dSOC|>=20%, R^2>=0.985, |I|>=6A).
        3. Closed-Loop Round-Trip Efficiency: Longest matched-SOC window (|SOC_end - SOC_start| <= 2%, >=30 kWh cycled)
           from hourly_rollups + pure electrochemical Voltage Efficiency (V_dis_avg / V_chg_avg) from 2s raw samples.
        4. Cycle Longevity & SOC Residency: Full-equivalent cycles (FEC) against 6,000-cycle Grade-A LiFePO4 baseline.
        """
        nom_kwh = max(1.0, float(nominal_kwh))
        nom_ah = (nom_kwh * 1000.0) / 51.2  # Standard 16S LiFePO4 nominal voltage = 51.2V

        def _pct(vals: list[float], p: float) -> float:
            if not vals:
                return 0.0
            s = sorted(vals)
            if len(s) == 1:
                return float(s[0])
            idx = (len(s) - 1) * p
            lo = int(idx)
            hi = min(len(s) - 1, lo + 1)
            return float(s[lo] + (s[hi] - s[lo]) * (idx - lo))

        with self._lock:
            raw_rows = self._conn.execute(
                """
                SELECT ts, bat_w, bat_v, bat_a, bat_soc
                FROM samples
                WHERE bat_v IS NOT NULL AND bat_v > 40 AND bat_soc IS NOT NULL
                ORDER BY ts ASC
                """
            ).fetchall()

            h_rows = self._conn.execute(
                """
                SELECT hour_ts, bat_charge_wh, bat_discharge_wh, min_soc, max_soc
                FROM hourly_rollups
                ORDER BY hour_ts ASC
                """
            ).fetchall()

        # ── 1. DCIR (mOhm), Voltage Efficiency, & SOC Residency from 2s raw samples ──
        dcir_vals: list[float] = []
        v_chg_w_sum = 0.0
        v_chg_wt = 0.0
        v_dis_w_sum = 0.0
        v_dis_wt = 0.0
        min_v: float | None = None
        max_v: float | None = None
        soc_bins = [0, 0, 0, 0, 0]  # 0-20, 20-40, 40-60, 60-80, 80-100

        for idx, r in enumerate(raw_rows):
            bv = float(r["bat_v"])
            ba = float(r["bat_a"] or 0.0)
            soc = int(r["bat_soc"])
            if min_v is None or bv < min_v:
                min_v = bv
            if max_v is None or bv > max_v:
                max_v = bv
            b_idx = min(4, max(0, soc // 20))
            soc_bins[b_idx] += 1

            if ba >= 5.0:
                v_chg_w_sum += bv * ba
                v_chg_wt += ba
            elif ba <= -5.0:
                v_dis_w_sum += bv * abs(ba)
                v_dis_wt += abs(ba)

            if idx > 0:
                prev = raw_rows[idx - 1]
                dt = int(r["ts"]) - int(prev["ts"])
                if 1 <= dt <= 6 and int(prev["bat_soc"]) == soc:
                    di = ba - float(prev["bat_a"] or 0.0)
                    dv = bv - float(prev["bat_v"])
                    if abs(di) >= 12.0 and dv * di > 0:
                        r_mohm = (dv / di) * 1000.0
                        if 2.0 <= r_mohm <= 150.0:
                            dcir_vals.append(r_mohm)

        dcir_median = round(_pct(dcir_vals, 0.5), 1) if len(dcir_vals) >= 5 else None
        dcir_p25 = round(_pct(dcir_vals, 0.25), 1) if len(dcir_vals) >= 5 else None
        dcir_p75 = round(_pct(dcir_vals, 0.75), 1) if len(dcir_vals) >= 5 else None
        dcir_status = (
            "calibrating"
            if dcir_median is None
            else "excellent"
            if dcir_median <= 22.0
            else "good"
            if dcir_median <= 40.0
            else "elevated"
        )

        avg_chg_v = round(v_chg_w_sum / v_chg_wt, 2) if v_chg_wt > 0 else None
        avg_dis_v = round(v_dis_w_sum / v_dis_wt, 2) if v_dis_wt > 0 else None
        voltage_eff_pct = (
            round(min(100.0, 100.0 * avg_dis_v / avg_chg_v), 1)
            if avg_chg_v and avg_dis_v and avg_chg_v > 40
            else None
        )

        # ── 2. Zig-Zag 3% Hysteresis Monotonic Legs + OLS Capacity Regression ──
        calibration_legs: list[dict[str, Any]] = []
        if len(raw_rows) >= 30:
            # Build cumulative trapezoidal energy/Ah series (splitting resets cleanly on gaps > 120s)
            runs: list[list[tuple[int, int, float, float, float, float]]] = []
            cur_run: list[tuple[int, int, float, float, float, float]] = [
                (
                    int(raw_rows[0]["ts"]),
                    int(raw_rows[0]["bat_soc"]),
                    0.0,
                    0.0,
                    float(raw_rows[0]["bat_a"] or 0.0),
                    float(raw_rows[0]["bat_v"]),
                )
            ]
            e_wh = 0.0
            ah = 0.0
            for i in range(1, len(raw_rows)):
                dt = int(raw_rows[i]["ts"]) - int(raw_rows[i - 1]["ts"])
                if dt <= 0:
                    continue
                if dt > 120:
                    if len(cur_run) >= 30:
                        runs.append(cur_run)
                    e_wh = 0.0
                    ah = 0.0
                    cur_run = [
                        (
                            int(raw_rows[i]["ts"]),
                            int(raw_rows[i]["bat_soc"]),
                            0.0,
                            0.0,
                            float(raw_rows[i]["bat_a"] or 0.0),
                            float(raw_rows[i]["bat_v"]),
                        )
                    ]
                    continue
                if dt <= 30:
                    p_avg = 0.5 * (float(raw_rows[i]["bat_w"] or 0.0) + float(raw_rows[i - 1]["bat_w"] or 0.0))
                    i_avg = 0.5 * (float(raw_rows[i]["bat_a"] or 0.0) + float(raw_rows[i - 1]["bat_a"] or 0.0))
                    e_wh += p_avg * dt / 3600.0
                    ah += i_avg * dt / 3600.0
                cur_run.append(
                    (
                        int(raw_rows[i]["ts"]),
                        int(raw_rows[i]["bat_soc"]),
                        e_wh,
                        ah,
                        float(raw_rows[i]["bat_a"] or 0.0),
                        float(raw_rows[i]["bat_v"]),
                    )
                )
            if len(cur_run) >= 30:
                runs.append(cur_run)

            for pts in runs:
                legs_idx: list[tuple[int, int, int]] = []
                ext_i = 0
                start_i = 0
                direction = 0
                for i in range(1, len(pts)):
                    soc = pts[i][1]
                    ext_soc = pts[ext_i][1]
                    if direction == 0:
                        if soc >= ext_soc + 4:
                            direction = 1
                            start_i = ext_i
                            ext_i = i
                        elif soc <= ext_soc - 4:
                            direction = -1
                            start_i = ext_i
                            ext_i = i
                    elif direction == 1:
                        if soc >= ext_soc:
                            ext_i = i
                        elif soc <= ext_soc - 3:
                            legs_idx.append((1, start_i, ext_i))
                            direction = -1
                            start_i = ext_i
                            ext_i = i
                    else:
                        if soc <= ext_soc:
                            ext_i = i
                        elif soc >= ext_soc + 3:
                            legs_idx.append((-1, start_i, ext_i))
                            direction = 1
                            start_i = ext_i
                            ext_i = i
                if direction != 0 and ext_i > start_i:
                    legs_idx.append((direction, start_i, ext_i))

                for d, a, b in legs_idx:
                    sub = pts[a : b + 1]
                    dsoc = sub[-1][1] - sub[0][1]
                    if abs(dsoc) < 12 or len(sub) < 20:
                        continue
                    xs = [p[1] for p in sub]
                    ys = [p[2] for p in sub]
                    yah = [p[3] for p in sub]
                    mx = sum(xs) / len(xs)
                    my = sum(ys) / len(ys)
                    mya = sum(yah) / len(yah)
                    sxx = sum((x - mx) ** 2 for x in xs)
                    if sxx <= 0:
                        continue
                    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
                    sxya = sum((x - mx) * (y - mya) for x, y in zip(xs, yah))
                    syy = sum((y - my) ** 2 for y in ys)
                    if sxy <= 0 or syy <= 0:
                        continue
                    slope_kwh = (sxy / sxx) * 100.0 / 1000.0
                    slope_ah = (sxya / sxx) * 100.0
                    r2 = (sxy * sxy) / (sxx * syy)
                    dur_s = max(1, sub[-1][0] - sub[0][0])
                    avg_a = sum(p[4] for p in sub) / len(sub)
                    avg_v = sum(p[5] for p in sub) / len(sub)
                    net_kwh = abs(sub[-1][2] - sub[0][2]) / 1000.0

                    # High-SNR criterion: deep swing >= 20%, strong linearity R^2 >= 0.985, avg |I| >= 6A
                    high_snr = abs(dsoc) >= 20 and r2 >= 0.985 and abs(avg_a) >= 6.0 and 0.4 * nom_kwh <= slope_kwh <= 1.35 * nom_kwh
                    calibration_legs.append(
                        {
                            "kind": "charge" if d == 1 else "discharge",
                            "start_ts": sub[0][0],
                            "end_ts": sub[-1][0],
                            "duration_min": round(dur_s / 60.0),
                            "soc_start": sub[0][1],
                            "soc_end": sub[-1][1],
                            "delta_soc": dsoc,
                            "net_kwh": round(net_kwh, 2),
                            "implied_kwh": round(slope_kwh, 2),
                            "implied_ah": round(slope_ah, 1),
                            "r2": round(r2, 4),
                            "avg_a": round(avg_a, 1),
                            "avg_v": round(avg_v, 2),
                            "high_snr": high_snr,
                        }
                    )

        calibration_legs.sort(key=lambda x: x["end_ts"], reverse=True)
        good_legs = [g for g in calibration_legs if g["high_snr"]]

        measured_kwh: float | None = None
        measured_ah: float | None = None
        health_pct: float | None = None
        cap_confidence = "calibrating"
        if good_legs:
            # Prefer high-SNR legs weighted by |delta_soc| * r2
            # Note: Charge-leg energy includes ~1/sqrt(v_eff) voltage polarization (~2%), normalize gently to usable discharge equiv
            v_factor = (voltage_eff_pct / 100.0) if voltage_eff_pct else 0.97
            w_sum = 0.0
            kwh_acc = 0.0
            ah_acc = 0.0
            for g in good_legs:
                wt = abs(g["delta_soc"]) * g["r2"]
                eff_kwh = g["implied_kwh"] * (v_factor if g["kind"] == "charge" else 1.0)
                kwh_acc += eff_kwh * wt
                ah_acc += g["implied_ah"] * wt
                w_sum += wt
            measured_kwh = round(kwh_acc / w_sum, 2)
            measured_ah = round(ah_acc / w_sum, 1)
            health_pct = round(min(105.0, (measured_kwh / nom_kwh) * 100.0), 1)
            deep_count = sum(1 for g in good_legs if abs(g["delta_soc"]) >= 25)
            cap_confidence = "high" if deep_count >= 3 else "moderate"

        # ── 3. Matched-SOC Closed-Loop System RTE & Lifetime Cycles from hourly_rollups ──
        total_chg_kwh = sum(float(r["bat_charge_wh"] or 0.0) for r in h_rows) / 1000.0
        total_dis_kwh = sum(float(r["bat_discharge_wh"] or 0.0) for r in h_rows) / 1000.0
        fec = total_dis_kwh / nom_kwh

        days_span = 0.0
        if len(h_rows) >= 2:
            days_span = max(1.0, (int(h_rows[-1]["hour_ts"]) - int(h_rows[0]["hour_ts"])) / 86400.0)
        cycles_per_day = round(fec / days_span, 2) if days_span >= 1.0 else 0.0
        rated_cycles = 6000
        cycles_remaining_pct = round(max(0.0, (1.0 - fec / rated_cycles) * 100.0), 2)
        est_years_to_eol = (
            round((rated_cycles - fec) / (cycles_per_day * 365.25), 1)
            if cycles_per_day > 0.05
            else None
        )

        # Find longest SOC-matched span (|soc_end - soc_start| <= 2%) with >= 30 kWh charged
        soc_hrows = [r for r in h_rows if r["min_soc"] is not None and r["max_soc"] is not None]
        matched_rte: dict[str, Any] | None = None
        if len(soc_hrows) >= 12:
            best_span = -1
            for a in range(len(soc_hrows)):
                if len(soc_hrows) - 1 - a <= best_span:
                    break
                sa = 0.5 * (int(soc_hrows[a]["min_soc"]) + int(soc_hrows[a]["max_soc"]))
                for b in range(len(soc_hrows) - 1, a + max(11, best_span), -1):
                    sb = 0.5 * (int(soc_hrows[b]["min_soc"]) + int(soc_hrows[b]["max_soc"]))
                    if abs(sb - sa) <= 2.0:
                        chg_k = sum(float(r["bat_charge_wh"] or 0.0) for r in soc_hrows[a : b + 1]) / 1000.0
                        dis_k = sum(float(r["bat_discharge_wh"] or 0.0) for r in soc_hrows[a : b + 1]) / 1000.0
                        if chg_k >= 25.0 and dis_k > 0:
                            best_span = b - a
                            matched_rte = {
                                "rte_pct": round(min(99.5, 100.0 * dis_k / chg_k), 1),
                                "hours": b - a,
                                "soc_start": round(sa),
                                "soc_end": round(sb),
                                "charge_kwh": round(chg_k, 1),
                                "discharge_kwh": round(dis_k, 1),
                                "method": "matched_soc_loop",
                            }
                            break

        # SOC residency percentages (use hourly_rollups if raw_rows < 500 for broader perspective)
        if sum(soc_bins) < 500 and soc_hrows:
            soc_bins = [0, 0, 0, 0, 0]
            for r in soc_hrows:
                mid = int(round(0.5 * (int(r["min_soc"]) + int(r["max_soc"]))))
                soc_bins[min(4, max(0, mid // 20))] += 1
        bin_total = max(1, sum(soc_bins))
        bin_labels = ["0–20%", "20–40%", "40–60%", "60–80%", "80–100%"]
        soc_residency = [
            {"band": bin_labels[i], "pct": round(100.0 * soc_bins[i] / bin_total, 1)}
            for i in range(5)
        ]

        # ── 4. LiFePO4 Battery Guardian: Top-Balance Tracker + Low-SOC Voltage Sag Watch ──
        now_ts = int(time.time())
        last_full_ts: int | None = None
        for r in reversed(raw_rows):
            s_v = int(r["bat_soc"]) if r["bat_soc"] is not None else 0
            v_v = float(r["bat_v"] or 0.0)
            if s_v >= 99 or v_v >= 55.2:
                last_full_ts = int(r["ts"])
                break
        if last_full_ts is None:
            for r in reversed(h_rows):
                if r["max_soc"] is not None and int(r["max_soc"]) >= 99:
                    last_full_ts = int(r["hour_ts"])
                    break

        days_since_top_balance = (
            round(max(0.0, (now_ts - last_full_ts) / 86400.0), 1)
            if last_full_ts is not None
            else None
        )
        cutoff_14d = now_ts - 14 * 86400
        socs_14d = [
            int(r["max_soc"])
            for r in h_rows
            if int(r["hour_ts"]) >= cutoff_14d and r["max_soc"] is not None
        ]
        peak_soc_14d = max(socs_14d) if socs_14d else None

        if days_since_top_balance is not None:
            if days_since_top_balance <= 14.0:
                tb_status = "balanced"
                tb_advice = f"Pack reached 100% top-balance {days_since_top_balance:.0f}d ago — cells and BMS coulomb counter are well-calibrated."
            elif days_since_top_balance <= 21.0:
                tb_status = "due_soon"
                tb_advice = f"{days_since_top_balance:.0f} days since last 100% charge — plan a full charge (>55.5 V) soon to keep 16S LiFePO4 cells balanced."
            else:
                tb_status = "overdue"
                tb_advice = f"{days_since_top_balance:.0f} days without a 100% top-balance — prolonged partial cycling can cause SOC drift and early 15% cutoff."
        elif days_span >= 7.0:
            tb_status = "overdue"
            peak_lbl = f"{peak_soc_14d}%" if peak_soc_14d is not None else "—"
            tb_advice = f"No 100% charge recorded in {days_span:.0f}d tracked (14d peak {peak_lbl}) — let the pack top-balance to 100% to recalibrate BMS & cells."
        else:
            tb_status = "calibrating"
            tb_advice = "Tracking charge peaks — aim for a 100% top-balance charge every 2–3 weeks."

        # Low-SOC voltage sag watch (samples <= 25% SOC)
        low_soc_vs: list[float] = []
        at_20_vs: list[float] = []
        sag_samples: list[float] = []
        min_soc_7d: int | None = None
        for r in raw_rows:
            s_v = r["bat_soc"]
            v_v = r["bat_v"]
            w_v = float(r["bat_w"] or 0.0)
            if s_v is None or v_v is None or float(v_v) <= 30.0:
                continue
            si = int(s_v)
            vf = float(v_v)
            if min_soc_7d is None or si < min_soc_7d:
                min_soc_7d = si
            if si <= 25:
                low_soc_vs.append(vf)
                if 18 <= si <= 22:
                    at_20_vs.append(vf)
                if w_v < -250.0:
                    # Reference resting 16S LFP at ~20% is ~51.6V; estimate sag V per kW
                    sag_samples.append(max(0.0, (51.6 - vf) / (abs(w_v) / 1000.0)))

        min_v_under_25 = round(min(low_soc_vs), 2) if low_soc_vs else None
        median_v_at_20 = round(_pct(at_20_vs, 0.5), 2) if at_20_vs else None
        sag_v_per_kw = round(_pct(sag_samples, 0.5), 2) if len(sag_samples) >= 5 else None

        if not low_soc_vs:
            sag_status = "no_low_soc_events"
            sag_note = "Pack stayed above 25% SOC across the last 7 days — zero deep-discharge stress."
        elif min_v_under_25 is not None and min_v_under_25 < 49.0:
            sag_status = "alert"
            sag_note = f"Pack sagged to {min_v_under_25:.2f} V below 25% SOC — high risk of single-cell UVP / sudden 15% BMS shutdown."
        elif (min_v_under_25 is not None and min_v_under_25 < 50.2) or (min_soc_7d is not None and min_soc_7d <= 16):
            sag_status = "watch"
            sag_note = f"Low-SOC knee observed (min {min_v_under_25:.2f} V, floor {min_soc_7d}%) — avoid heavy loads near 20% and schedule a 100% balance."
        else:
            sag_status = "healthy"
            sag_note = f"Voltage stayed stiff below 25% SOC (min {min_v_under_25:.2f} V{f', median {median_v_at_20:.2f} V @ ~20%' if median_v_at_20 else ''})."

        throughput_mwh = round((total_chg_kwh + total_dis_kwh) / 2000.0, 3)

        return {
            "ok": True,
            "nominal_kwh": nom_kwh,
            "nominal_ah": round(nom_ah, 1),
            "measured_kwh": measured_kwh,
            "measured_ah": measured_ah,
            "health_pct": health_pct,
            "capacity_confidence": cap_confidence,
            "dcir": {
                "median_mohm": dcir_median,
                "p25_mohm": dcir_p25,
                "p75_mohm": dcir_p75,
                "transitions": len(dcir_vals),
                "status": dcir_status,
            },
            "efficiency": {
                "system_rte": matched_rte,
                "voltage_eff_pct": voltage_eff_pct,
                "avg_charge_v": avg_chg_v,
                "avg_discharge_v": avg_dis_v,
            },
            "voltage_envelope": {
                "min_v": round(min_v, 2) if min_v is not None else None,
                "max_v": round(max_v, 2) if max_v is not None else None,
                "avg_charge_v": avg_chg_v,
                "avg_discharge_v": avg_dis_v,
            },
            "lifecycle": {
                "total_charge_kwh": round(total_chg_kwh, 1),
                "total_discharge_kwh": round(total_dis_kwh, 1),
                "throughput_mwh": throughput_mwh,
                "full_equivalent_cycles": round(fec, 1),
                "rated_cycles": rated_cycles,
                "remaining_pct": cycles_remaining_pct,
                "cycles_per_day": cycles_per_day,
                "est_years_to_eol": est_years_to_eol,
                "days_tracked": round(days_span, 1),
            },
            "guardian": {
                "last_full_ts": last_full_ts,
                "days_since_top_balance": days_since_top_balance,
                "peak_soc_14d": peak_soc_14d,
                "top_balance_status": tb_status,
                "top_balance_advice": tb_advice,
                "low_soc_watch": {
                    "status": sag_status,
                    "min_v_under_25": min_v_under_25,
                    "median_v_at_20": median_v_at_20,
                    "sag_v_per_kw": sag_v_per_kw,
                    "min_soc_7d": min_soc_7d,
                    "samples_below_25": len(low_soc_vs),
                    "note": sag_note,
                },
            },
            "soc_residency": soc_residency,
            "calibration_legs": calibration_legs[:10],
            "raw_samples_analyzed": len(raw_rows),
        }

    def get_mppt_diagnostics(
        self,
        days: int = 7,
        date_str: str | None = None,
        kwp: float = 5.0,
    ) -> dict[str, Any]:
        """Physics-grounded Dual-MPPT string topology inference, per-panel normalized curves & shading loss engine.

        1. Infers exact string panel counts (e.g. 6S + 7S = 13 panels) from 90th-percentile operating MPP voltages.
        2. Normalizes output to W/panel so unequal strings are compared fairly apples-to-apples.
        3. Detects time-of-day shading windows (>22% deficit vs unshaded reference ratio), bypass-diode activation
           (>=12% voltage collapse under current >= 1.8A), and integrates exact shading kWh losses.
        """
        days = max(1, min(30, int(days)))
        kwp = max(1.0, float(kwp))
        total_panels = max(2, int(round(kwp / 0.55)))
        now_ts = int(time.time())
        cutoff_ts = now_ts - days * 86400

        def _pct(vals: list[float], p: float) -> float:
            if not vals:
                return 0.0
            s = sorted(vals)
            if len(s) == 1:
                return float(s[0])
            idx = (len(s) - 1) * p
            lo = int(idx)
            hi = min(len(s) - 1, lo + 1)
            return float(s[lo] + (s[hi] - s[lo]) * (idx - lo))

        with self._lock:
            raw_pv = self._conn.execute(
                """
                SELECT ts, pv1_w, pv1_v, pv1_a, pv2_w, pv2_v, pv2_a
                FROM samples
                WHERE ts >= ? AND pv_w > 20
                ORDER BY ts ASC
                """,
                (cutoff_ts,),
            ).fetchall()

            sh_rows = self._conn.execute(
                """
                SELECT hour_ts, pv1_wh, pv2_wh, peak_pv1_w, peak_pv2_w, max_pv1_v, max_pv2_v
                FROM string_hourly
                WHERE hour_ts >= ?
                ORDER BY hour_ts ASC
                """,
                (cutoff_ts,),
            ).fetchall()

        # ── 1. Auto-infer string panel counts & unshaded Vmp90 ──
        v1_active = [float(r["pv1_v"]) for r in raw_pv if float(r["pv1_a"] or 0) >= 1.5 and float(r["pv1_v"] or 0) > 60]
        v2_active = [float(r["pv2_v"]) for r in raw_pv if float(r["pv2_a"] or 0) >= 1.5 and float(r["pv2_v"] or 0) > 60]
        if not v1_active:
            v1_active = [float(r["pv1_v"]) for r in raw_pv if float(r["pv1_v"] or 0) > 60]
        if not v2_active:
            v2_active = [float(r["pv2_v"]) for r in raw_pv if float(r["pv2_v"] or 0) > 60]

        vmp1 = round(_pct(v1_active, 0.90), 1) if v1_active else 0.0
        vmp2 = round(_pct(v2_active, 0.90), 1) if v2_active else 0.0

        if vmp1 > 60 and vmp2 > 60:
            n1 = max(1, min(total_panels - 1, int(round(total_panels * vmp1 / (vmp1 + vmp2)))))
            n2 = total_panels - n1
        else:
            n1 = total_panels // 2
            n2 = total_panels - n1

        kwp1 = round(kwp * n1 / total_panels, 2)
        kwp2 = round(kwp * n2 / total_panels, 2)
        v_panel_1 = round(vmp1 / n1, 1) if vmp1 > 0 else None
        v_panel_2 = round(vmp2 / n2, 1) if vmp2 > 0 else None

        # Compute unshaded reference ratio (normalized pv1/panel divided by pv2/panel during strong sun)
        norm_ratios = []
        for r in raw_pv:
            w1p = float(r["pv1_w"] or 0.0) / n1
            w2p = float(r["pv2_w"] or 0.0) / n2
            if w1p >= 55.0 and w2p >= 55.0:
                norm_ratios.append(w1p / w2p)
        ref_ratio = _pct(norm_ratios, 0.85) if len(norm_ratios) >= 20 else 1.0
        ref_ratio = max(0.75, min(1.30, ref_ratio))

        # Group available raw dates
        by_date: dict[str, list[Any]] = {}
        for r in raw_pv:
            d_key = datetime.fromtimestamp(int(r["ts"])).strftime("%Y-%m-%d")
            by_date.setdefault(d_key, []).append(r)

        avail_dates = sorted(by_date.keys())
        selected_date = (
            date_str
            if date_str and date_str in by_date
            else (avail_dates[-1] if avail_dates else datetime.now().strftime("%Y-%m-%d"))
        )
        day_rows = by_date.get(selected_date, [])

        # ── 2. Build 15-minute diurnal curve & shading / bypass-diode detection ──
        slots_acc: dict[int, dict[str, Any]] = {}
        day_pv1_wh = 0.0
        day_pv2_wh = 0.0
        peak_pv1_w = 0.0
        peak_pv2_w = 0.0

        prev_ts: int | None = None
        for r in day_rows:
            ts = int(r["ts"])
            dt_obj = datetime.fromtimestamp(ts)
            slot_min = (dt_obj.hour * 60 + dt_obj.minute) // 15 * 15
            p1 = max(0.0, float(r["pv1_w"] or 0.0))
            p2 = max(0.0, float(r["pv2_w"] or 0.0))
            v1 = float(r["pv1_v"] or 0.0)
            v2 = float(r["pv2_v"] or 0.0)
            a1 = float(r["pv1_a"] or 0.0)
            a2 = float(r["pv2_a"] or 0.0)

            if p1 > peak_pv1_w:
                peak_pv1_w = p1
            if p2 > peak_pv2_w:
                peak_pv2_w = p2

            if prev_ts is not None:
                dt = ts - prev_ts
                if 0 < dt <= 30:
                    day_pv1_wh += p1 * dt / 3600.0
                    day_pv2_wh += p2 * dt / 3600.0
            prev_ts = ts

            acc = slots_acc.setdefault(
                slot_min,
                {"p1": [], "p2": [], "v1": [], "v2": [], "a1": [], "a2": []},
            )
            acc["p1"].append(p1)
            acc["p2"].append(p2)
            acc["v1"].append(v1)
            acc["v2"].append(v2)
            acc["a1"].append(a1)
            acc["a2"].append(a2)

        curve: list[dict[str, Any]] = []
        shading_events: list[dict[str, Any]] = []
        total_loss_wh = 0.0
        cur_ev: dict[str, Any] | None = None

        def _fmt_slot(m: int) -> str:
            return f"{m // 60:02d}:{m % 60:02d}"

        for m in range(6 * 60, 19 * 60, 15):
            acc = slots_acc.get(m)
            lbl = _fmt_slot(m)
            if not acc or len(acc["p1"]) < 3:
                if cur_ev is not None:
                    shading_events.append(cur_ev)
                    cur_ev = None
                continue

            p1 = sum(acc["p1"]) / len(acc["p1"])
            p2 = sum(acc["p2"]) / len(acc["p2"])
            v1 = sum(acc["v1"]) / len(acc["v1"])
            v2 = sum(acc["v2"]) / len(acc["v2"])
            a1 = sum(acc["a1"]) / len(acc["a1"])
            a2 = sum(acc["a2"]) / len(acc["a2"])
            w1p = p1 / n1
            w2p = p2 / n2

            shaded: str | None = None
            deficit_pct = 0.0
            slot_loss_wh = 0.0

            if max(w1p, w2p) >= 45.0:
                # Expected PV1 per-panel given PV2, using unshaded orientation ratio
                exp_w1p = w2p * ref_ratio
                exp_w2p = w1p / ref_ratio
                if w2p >= 45.0 and w1p < exp_w1p * 0.78:
                    shaded = "pv1"
                    deficit_pct = (1.0 - w1p / max(1.0, exp_w1p)) * 100.0
                    slot_loss_wh = max(0.0, (exp_w1p * n1 - p1) * 0.25)
                elif w1p >= 45.0 and w2p < exp_w2p * 0.78:
                    shaded = "pv2"
                    deficit_pct = (1.0 - w2p / max(1.0, exp_w2p)) * 100.0
                    slot_loss_wh = max(0.0, (exp_w2p * n2 - p2) * 0.25)

            bypass_diode: str | None = None
            if vmp1 > 80 and a1 >= 1.8 and v1 <= vmp1 * 0.88:
                bypass_diode = "pv1"
            elif vmp2 > 80 and a2 >= 1.8 and v2 <= vmp2 * 0.88:
                bypass_diode = "pv2"

            total_loss_wh += slot_loss_wh

            curve.append(
                {
                    "label": lbl,
                    "pv1_w": round(p1),
                    "pv2_w": round(p2),
                    "pv1_w_panel": round(w1p, 1),
                    "pv2_w_panel": round(w2p, 1),
                    "pv1_v": round(v1, 1),
                    "pv2_v": round(v2, 1),
                    "pv1_a": round(a1, 2),
                    "pv2_a": round(a2, 2),
                    "shaded": shaded,
                    "bypass_diode": bypass_diode,
                    "deficit_pct": round(deficit_pct),
                    "loss_wh": round(slot_loss_wh, 1),
                }
            )

            # Merge contiguous shading windows for the same string
            if shaded is not None:
                v_str = v1 if shaded == "pv1" else v2
                if cur_ev is not None and cur_ev["string"] == shaded and cur_ev["_end_m"] == m:
                    cur_ev["_end_m"] = m + 15
                    cur_ev["end"] = _fmt_slot(m + 15)
                    cur_ev["duration_min"] += 15
                    cur_ev["loss_kwh"] = round(cur_ev["loss_kwh"] + slot_loss_wh / 1000.0, 3)
                    cur_ev["peak_deficit_pct"] = max(cur_ev["peak_deficit_pct"], round(deficit_pct))
                    cur_ev["min_v"] = round(min(cur_ev["min_v"], v_str), 1)
                    if bypass_diode == shaded:
                        cur_ev["bypass_triggered"] = True
                else:
                    if cur_ev is not None:
                        shading_events.append(cur_ev)
                    cur_ev = {
                        "string": shaded,
                        "start": lbl,
                        "end": _fmt_slot(m + 15),
                        "_end_m": m + 15,
                        "duration_min": 15,
                        "loss_kwh": round(slot_loss_wh / 1000.0, 3),
                        "peak_deficit_pct": round(deficit_pct),
                        "min_v": round(v_str, 1),
                        "bypass_triggered": bypass_diode == shaded,
                    }
            else:
                if cur_ev is not None:
                    shading_events.append(cur_ev)
                    cur_ev = None

        if cur_ev is not None:
            shading_events.append(cur_ev)

        cleaned_events = [
            {k: v for k, v in ev.items() if not k.startswith("_")}
            for ev in shading_events
            if ev["loss_kwh"] >= 0.02 or ev["duration_min"] >= 30
        ]

        # Multi-day string totals from permanent string_hourly
        win_pv1_kwh = sum(float(r["pv1_wh"] or 0.0) for r in sh_rows) / 1000.0
        win_pv2_kwh = sum(float(r["pv2_wh"] or 0.0) for r in sh_rows) / 1000.0
        day_pv1_kwh = day_pv1_wh / 1000.0
        day_pv2_kwh = day_pv2_wh / 1000.0

        # ── 3. Panel Dust / Soiling & String Asymmetry Detector (45-day clear-sky benchmark) ──
        daily_45 = self.get_daily_pv_history(days=45)
        today_str = datetime.now().strftime("%Y-%m-%d")
        # Use completed days (plus today if past 14:00) with meaningful sun to avoid cloudy false alarms
        min_sunny_peak_w = kwp * 1000.0 * 0.25
        sunny_days: list[tuple[str, float, float]] = []
        for d_key in sorted(daily_45.keys()):
            if d_key == today_str and datetime.now().hour < 14:
                continue
            info = daily_45[d_key]
            if info["peak_pv_w"] >= min_sunny_peak_w and info["pv_kwh"] >= 2.0:
                sunny_days.append((d_key, info["peak_pv_w"], info["pv_kwh"]))

        soiling_status = "calibrating"
        soiling_loss_pct: float | None = None
        est_weekly_loss_kwh: float | None = None
        benchmark_peak_w: float | None = None
        benchmark_date: str | None = None
        recent_peak_w: float | None = None
        soiling_advice = "Collecting at least 7 clear-sky days to build your clean-panel benchmark."

        if len(sunny_days) >= 7:
            peaks = [x[1] for x in sunny_days]
            benchmark_peak_w = round(_pct(peaks, 0.90), 0)
            best_day = max(sunny_days, key=lambda x: x[1])
            benchmark_date = best_day[0]
            # Compare against the BEST clear day in the last 5 sunny days so clouds never trigger wash alerts
            recent_slice = sunny_days[-5:]
            recent_peak_w = round(max(x[1] for x in recent_slice), 0)
            avg_sunny_kwh = sum(x[2] for x in sunny_days[-14:]) / max(1, len(sunny_days[-14:]))

            if benchmark_peak_w > 0:
                raw_drop = (1.0 - (recent_peak_w / benchmark_peak_w)) * 100.0
                soiling_loss_pct = round(max(0.0, min(60.0, raw_drop)), 1)
                est_weekly_loss_kwh = round((soiling_loss_pct / 100.0) * avg_sunny_kwh * 7.0, 1)

                if soiling_loss_pct >= 14.0:
                    soiling_status = "wash_recommended"
                    soiling_advice = f"Recent clear-sky peak ({int(recent_peak_w)} W) is {soiling_loss_pct:.0f}% below your clean benchmark ({int(benchmark_peak_w)} W) — washing panels could recover ~{est_weekly_loss_kwh:.1f} kWh/week."
                elif soiling_loss_pct >= 8.0:
                    soiling_status = "mild_dust"
                    soiling_advice = f"Mild dust buildup detected (~{soiling_loss_pct:.0f}% below clean peak {int(benchmark_peak_w)} W, ~{est_weekly_loss_kwh:.1f} kWh/week). Keep an eye on clear-day peaks."
                else:
                    soiling_status = "clean"
                    soiling_advice = f"Panels performing within {soiling_loss_pct:.0f}% of your 45-day clean-sky benchmark ({int(benchmark_peak_w)} W) — no wash needed."

        sy1 = win_pv1_kwh / max(0.1, kwp1)
        sy2 = win_pv2_kwh / max(0.1, kwp2)
        mppt_diff_pct = round(((sy1 - sy2) / max(0.1, max(sy1, sy2))) * 100.0, 1) if max(sy1, sy2) > 0.2 else 0.0
        if abs(mppt_diff_pct) >= 10.0:
            lagging = "MPPT 1" if mppt_diff_pct < 0 else "MPPT 2"
            mppt_balance_note = f"{lagging} is averaging {abs(mppt_diff_pct):.0f}% lower specific yield over the last {days}d — check for persistent shading or uneven dust on that string."
        else:
            mppt_balance_note = f"Both strings are well matched ({abs(mppt_diff_pct):.1f}% specific-yield spread over {days}d)."

        return {
            "ok": True,
            "selected_date": selected_date,
            "available_dates": avail_dates,
            "window_days": days,
            "topology": {
                "total_panels": total_panels,
                "pv1_panels": n1,
                "pv2_panels": n2,
                "pv1_kwp": kwp1,
                "pv2_kwp": kwp2,
                "pv1_vmp": vmp1,
                "pv2_vmp": vmp2,
                "pv1_v_per_panel": v_panel_1,
                "pv2_v_per_panel": v_panel_2,
                "unshaded_norm_ratio": round(ref_ratio, 3),
            },
            "day_summary": {
                "pv1_kwh": round(day_pv1_kwh, 2),
                "pv2_kwh": round(day_pv2_kwh, 2),
                "pv1_specific_yield": round(day_pv1_kwh / max(0.1, kwp1), 2),
                "pv2_specific_yield": round(day_pv2_kwh / max(0.1, kwp2), 2),
                "peak_pv1_w": round(peak_pv1_w),
                "peak_pv2_w": round(peak_pv2_w),
                "peak_pv1_w_panel": round(peak_pv1_w / n1, 1),
                "peak_pv2_w_panel": round(peak_pv2_w / n2, 1),
                "shading_loss_kwh": round(total_loss_wh / 1000.0, 2),
            },
            "window_summary": {
                "pv1_kwh": round(win_pv1_kwh, 2),
                "pv2_kwh": round(win_pv2_kwh, 2),
                "pv1_specific_yield": round(sy1, 2),
                "pv2_specific_yield": round(sy2, 2),
            },
            "soiling": {
                "status": soiling_status,
                "soiling_loss_pct": soiling_loss_pct,
                "est_weekly_loss_kwh": est_weekly_loss_kwh,
                "benchmark_peak_w": benchmark_peak_w,
                "benchmark_date": benchmark_date,
                "recent_peak_w": recent_peak_w,
                "sunny_days_analyzed": len(sunny_days),
                "mppt_diff_pct": mppt_diff_pct,
                "mppt_balance_note": mppt_balance_note,
                "advice": soiling_advice,
            },
            "shading_events": cleaned_events,
            "curve": curve,
        }

    def export_csv(self, limit: int = 5000) -> str:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM samples ORDER BY ts DESC LIMIT ?", (limit,)
            ).fetchall()
        buf = io.StringIO()
        if not rows:
            buf.write("timestamp,pv_w,load_w,bat_w,bat_soc,bat_v,grid_v,out_v\n")
            return buf.getvalue()
        cols = list(rows[0].keys())
        writer = csv.writer(buf)
        writer.writerow(["iso_time"] + cols)
        for r in reversed(rows):
            iso = datetime.fromtimestamp(r["ts"]).isoformat(timespec="seconds")
            writer.writerow([iso] + [r[c] for c in cols])
        return buf.getvalue()

    def close(self) -> None:
        with self._lock:
            self._conn.close()
