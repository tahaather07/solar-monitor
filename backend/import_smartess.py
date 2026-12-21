#!/usr/bin/env python3
"""Fast SmartESS / DessMonitor 5-minute telemetry backfill into local SQLite `solar.db`.

Unofficial community helper — not affiliated with, endorsed by, or supported by
EyeBond, SmartESS, or DessMonitor. You must supply your own DessMonitor
company key via `--company-key` or `SMARTESS_COMPANY_KEY`.

Uses persistent HTTPS keep-alive connections + concurrent day workers to pull
every available day of 5-minute historical telemetry (`queryDeviceDataOneDayPaging`)
and accurately integrate real hourly Solar PV, House Load, Grid Import, Battery
Charge/Discharge, Peak Power, and Min/Max SOC into `hourly_rollups`.
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import getpass
import hashlib
import http.client
import json
import os
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

API_HOST = "api.dessmonitor.com"


def sha1(s: str) -> str:
    return hashlib.sha1(s.encode("utf-8")).hexdigest().lower()


def fnum(val: Any) -> float:
    if val is None:
        return 0.0
    try:
        return float(str(val).strip().split()[0])
    except Exception:
        return 0.0


class DessClient:
    def __init__(self, username: str, password: str, company_key: str) -> None:
        self.username = username
        self.password = password
        self.company_key = company_key
        self.token: str | None = None
        self.secret: str | None = None
        self._tls = threading.local()

    def _conn(self) -> http.client.HTTPSConnection:
        c = getattr(self._tls, "conn", None)
        if c is None:
            c = http.client.HTTPSConnection(API_HOST, 443, timeout=18)
            self._tls.conn = c
        return c

    def _reset_conn(self) -> None:
        c = getattr(self._tls, "conn", None)
        if c is not None:
            try:
                c.close()
            except Exception:
                pass
            self._tls.conn = None

    def call(self, action: str, params: dict[str, Any] | None = None, retries: int = 4) -> dict[str, Any]:
        last_err: Exception | None = None
        for attempt in range(retries):
            act = f"&action={action}"
            for k, v in (params or {}).items():
                if v is not None:
                    act += f"&{k}={quote_plus(str(v))}"
            salt = str(int(time.time() * 1000))
            if self.token and self.secret and action != "authSource":
                sig = sha1(f"{salt}{self.secret}{self.token}{act}")
                path = f"/public/?sign={sig}&salt={salt}&token={self.token}{act}"
            else:
                sig = sha1(f"{salt}{sha1(self.password)}{act}")
                path = f"/public/?sign={sig}&salt={salt}{act}"
            try:
                c = self._conn()
                c.request("GET", path, headers={"User-Agent": "Mozilla/5.0", "Connection": "keep-alive"})
                resp = c.getresponse()
                raw = resp.read().decode("utf-8")
                return json.loads(raw)
            except Exception as e:
                last_err = e
                self._reset_conn()
                time.sleep(0.5 * (attempt + 1))
        raise last_err if last_err else RuntimeError(f"failed_{action}")

    def login(self) -> None:
        res = self.call(
            "authSource",
            {
                "usr": self.username,
                "company-key": self.company_key,
                "source": "1",
                "_app_client_": "web",
                "_app_id_": "solar-monitor",
                "_app_version_": "1.0.0",
            },
        )
        if res.get("err") != 0 or not isinstance(res.get("dat"), dict):
            raise RuntimeError(f"SmartESS auth failed: err={res.get('err')} desc={res.get('desc')}")
        self.token = res["dat"]["token"]
        self.secret = res["dat"]["secret"]


def find_earliest_date(client: DessClient, dev: dict[str, str], end_dt: datetime) -> datetime:
    lo = end_dt - timedelta(days=365 * 2)
    hi = end_dt
    earliest = end_dt
    # Quick probe backwards by 30-day jumps first
    probe = end_dt
    while probe > lo:
        nxt = probe - timedelta(days=30)
        res = client.call("queryDeviceDataOneDayPaging", {**dev, "date": nxt.strftime("%Y-%m-%d"), "page": 0, "pagesize": 1})
        if res.get("err") == 0 and (res.get("dat") or {}).get("total", 0) > 0:
            earliest = nxt
            probe = nxt
        else:
            lo = nxt
            hi = earliest
            break
    # Binary search exact first day
    while (hi - lo).days > 1:
        mid = lo + timedelta(days=(hi - lo).days // 2)
        res = client.call("queryDeviceDataOneDayPaging", {**dev, "date": mid.strftime("%Y-%m-%d"), "page": 0, "pagesize": 1})
        if res.get("err") == 0 and (res.get("dat") or {}).get("total", 0) > 0:
            earliest = mid
            hi = mid
        else:
            lo = mid
    return earliest


def fetch_day_hours(client: DessClient, dev: dict[str, str], day_str: str) -> tuple[str, int, dict[int, dict[str, Any]]]:
    """Fetch all 5-minute rows for `day_str` and integrate them into hourly rollup dicts."""
    all_rows: list[list[Any]] = []
    titles: list[str] = []
    page = 0
    while True:
        res = client.call(
            "queryDeviceDataOneDayPaging",
            {**dev, "date": day_str, "page": page, "pagesize": 400},
        )
        if res.get("err") != 0 or not isinstance(res.get("dat"), dict):
            break
        dat = res["dat"]
        if not titles:
            titles = [str(t.get("title", "")).strip() for t in dat.get("title") or []]
        rows = dat.get("row") or []
        for r in rows:
            if isinstance(r, dict) and isinstance(r.get("field"), list):
                all_rows.append(r["field"])
        total = int(dat.get("total") or 0)
        if len(all_rows) >= total or not rows:
            break
        page += 1

    if not all_rows or not titles:
        return day_str, 0, {}

    # Map column names dynamically
    idx = {t.lower(): i for i, t in enumerate(titles)}
    i_ts = idx.get("timestamp", 1)
    i_pv = idx.get("total pv power", 15)
    i_load = idx.get("output active power", 23)
    i_grid = idx.get("grid power", 20)
    i_bat = idx.get("battery power", 12)
    i_soc = idx.get("soc", 13)

    parsed: list[tuple[int, float, float, float, float, int | None]] = []
    for f in all_rows:
        try:
            ts_str = str(f[i_ts]).strip()
            dt = datetime.strptime(ts_str[:19], "%Y-%m-%d %H:%M:%S")
            ts = int(dt.timestamp())
        except Exception:
            continue
        pv_w = max(0.0, fnum(f[i_pv]) if i_pv < len(f) else 0.0)
        load_w = max(0.0, fnum(f[i_load]) if i_load < len(f) else 0.0)
        grid_w = max(0.0, fnum(f[i_grid]) if i_grid < len(f) else 0.0)
        bat_w = fnum(f[i_bat]) if i_bat < len(f) else 0.0
        soc_v = int(round(fnum(f[i_soc]))) if i_soc < len(f) else None
        parsed.append((ts, pv_w, load_w, grid_w, bat_w, soc_v))

    parsed.sort(key=lambda x: x[0])
    hours: dict[int, dict[str, Any]] = {}

    for k, (ts, pv_w, load_w, grid_w, bat_w, soc_v) in enumerate(parsed):
        # Interval duration (default 5 min = 300s, clamped to 60..900s)
        if k > 0:
            dt_s = ts - parsed[k - 1][0]
            if dt_s < 30 or dt_s > 900:
                dt_s = 300
        else:
            dt_s = 300
        dt_h = dt_s / 3600.0

        h_ts = int(datetime.fromtimestamp(ts).replace(minute=0, second=0, microsecond=0).timestamp())
        acc = hours.setdefault(
            h_ts,
            {
                "pv_wh": 0.0,
                "load_wh": 0.0,
                "grid_wh": 0.0,
                "chg_wh": 0.0,
                "dis_wh": 0.0,
                "peak_pv": 0.0,
                "peak_load": 0.0,
                "min_soc": None,
                "max_soc": None,
                "count": 0,
            },
        )
        acc["pv_wh"] += pv_w * dt_h
        acc["load_wh"] += load_w * dt_h
        acc["grid_wh"] += grid_w * dt_h
        acc["chg_wh"] += max(0.0, bat_w) * dt_h
        acc["dis_wh"] += max(0.0, -bat_w) * dt_h
        acc["peak_pv"] = max(acc["peak_pv"], pv_w)
        acc["peak_load"] = max(acc["peak_load"], load_w)
        if soc_v is not None and 0 <= soc_v <= 100:
            acc["min_soc"] = soc_v if acc["min_soc"] is None else min(acc["min_soc"], soc_v)
            acc["max_soc"] = soc_v if acc["max_soc"] is None else max(acc["max_soc"], soc_v)
        acc["count"] += 1

    return day_str, len(parsed), hours


def main() -> None:
    p = argparse.ArgumentParser(
        description=(
            "Unofficial SmartESS / DessMonitor 5-minute cloud history backfill into local SQLite. "
            "Not affiliated with or endorsed by EyeBond, SmartESS, or DessMonitor."
        )
    )
    p.add_argument("--username", default=os.environ.get("SMARTESS_USER", ""))
    p.add_argument("--password", default=os.environ.get("SMARTESS_PASS", ""))
    p.add_argument("--company-key", default=os.environ.get("SMARTESS_COMPANY_KEY", ""))
    p.add_argument("--username-file", default="")
    p.add_argument("--password-file", default="")
    p.add_argument("--db", default=str(Path(__file__).resolve().parent / "data" / "solar.db"))
    p.add_argument("--workers", type=int, default=6)
    args = p.parse_args()

    company_key = (args.company_key or "").strip()
    if not company_key:
        print("Error: --company-key (or SMARTESS_COMPANY_KEY env var) is required.", file=sys.stderr)
        sys.exit(2)

    username = Path(args.username_file).read_text(encoding="utf-8-sig").strip() if args.username_file else args.username
    if not username:
        username = input("SmartESS / DessMonitor username: ").strip()
    password = Path(args.password_file).read_text(encoding="utf-8-sig").strip() if args.password_file else args.password
    if not password:
        password = getpass.getpass("SmartESS / DessMonitor password: ")
    if not username or not password:
        print("Error: username and password required.", file=sys.stderr)
        sys.exit(2)

    client = DessClient(username, password, company_key)
    client.login()
    print("[auth] Logged into api.dessmonitor.com", flush=True)

    devs_res = client.call("webQueryDeviceEs", {"pagesize": 50})
    devs = (devs_res.get("dat") or {}).get("device") or []
    if not devs:
        print("No devices found on SmartESS account.")
        sys.exit(1)

    d0 = devs[0]
    dev = {
        "pn": str(d0["pn"]),
        "sn": str(d0["sn"]),
        "devcode": str(d0["devcode"]),
        "devaddr": str(d0["devaddr"]),
    }
    print(
        f"[device] pn={dev['pn']} sn={dev['sn']} devcode={dev['devcode']} "
        f"energyYear={d0.get('energyYear')} kWh energyTotal={d0.get('energyTotal')} kWh",
        flush=True,
    )

    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    earliest = find_earliest_date(client, dev, today)
    days = []
    cur = earliest
    while cur <= today:
        days.append(cur.strftime("%Y-%m-%d"))
        cur += timedelta(days=1)
    print(f"[range] Fetching {len(days)} days ({days[0]} → {days[-1]}) with {args.workers} workers...", flush=True)

    all_hours: dict[int, dict[str, Any]] = {}
    total_rows = 0
    days_with_data = 0

    with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(fetch_day_hours, client, dev, d) for d in days]
        for done_i, fut in enumerate(cf.as_completed(futs), 1):
            day_str, nrows, hrs = fut.result()
            if nrows > 0:
                days_with_data += 1
                total_rows += nrows
                all_hours.update(hrs)
            if done_i % 15 == 0 or done_i == len(days):
                print(f"  progress: {done_i}/{len(days)} days ({total_rows:,} 5-min rows, {len(all_hours):,} hours)", flush=True)

    os.makedirs(os.path.dirname(os.path.abspath(args.db)), exist_ok=True)
    conn = sqlite3.connect(args.db, timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS hourly_rollups (
            hour_ts INTEGER PRIMARY KEY,
            pv_wh REAL DEFAULT 0, load_wh REAL DEFAULT 0,
            grid_import_wh REAL DEFAULT 0, bat_charge_wh REAL DEFAULT 0,
            bat_discharge_wh REAL DEFAULT 0, peak_pv_w REAL DEFAULT 0,
            peak_load_w REAL DEFAULT 0, min_soc INTEGER, max_soc INTEGER,
            sample_count INTEGER DEFAULT 0
        );
        """
    )

    current_hour_ts = int(datetime.now().replace(minute=0, second=0, microsecond=0).timestamp())
    written = 0
    for h_ts, acc in sorted(all_hours.items()):
        # Preserve the current live hour if our 2s local collector already has more samples
        if h_ts == current_hour_ts:
            row = conn.execute("SELECT sample_count FROM hourly_rollups WHERE hour_ts = ?", (h_ts,)).fetchone()
            if row and row[0] > acc["count"]:
                continue
        conn.execute(
            """
            INSERT INTO hourly_rollups (
                hour_ts, pv_wh, load_wh, grid_import_wh, bat_charge_wh, bat_discharge_wh,
                peak_pv_w, peak_load_w, min_soc, max_soc, sample_count
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(hour_ts) DO UPDATE SET
                pv_wh = MAX(pv_wh, excluded.pv_wh),
                load_wh = MAX(load_wh, excluded.load_wh),
                grid_import_wh = MAX(grid_import_wh, excluded.grid_import_wh),
                bat_charge_wh = MAX(bat_charge_wh, excluded.bat_charge_wh),
                bat_discharge_wh = MAX(bat_discharge_wh, excluded.bat_discharge_wh),
                peak_pv_w = MAX(peak_pv_w, excluded.peak_pv_w),
                peak_load_w = MAX(peak_load_w, excluded.peak_load_w),
                min_soc = COALESCE(MIN(min_soc, excluded.min_soc), excluded.min_soc, min_soc),
                max_soc = COALESCE(MAX(max_soc, excluded.max_soc), excluded.max_soc, max_soc),
                sample_count = MAX(sample_count, excluded.sample_count)
            """,
            (
                h_ts,
                acc["pv_wh"], acc["load_wh"], acc["grid_wh"],
                acc["chg_wh"], acc["dis_wh"],
                acc["peak_pv"], acc["peak_load"],
                acc["min_soc"], acc["max_soc"],
                acc["count"],
            ),
        )
        written += 1

    conn.commit()
    tot_pv = sum(a["pv_wh"] for a in all_hours.values()) / 1000.0
    tot_ld = sum(a["load_wh"] for a in all_hours.values()) / 1000.0
    tot_gr = sum(a["grid_wh"] for a in all_hours.values()) / 1000.0
    conn.close()

    print("\n================ IMPORT COMPLETE ================")
    print(f"Days imported:    {days_with_data} ({days[0]} → {days[-1]})")
    print(f"5-min snapshots:  {total_rows:,}")
    print(f"Hourly rollups:   {written:,} written to {args.db}")
    print(f"Integrated PV:    {tot_pv:.1f} kWh (cloud energyYear: {d0.get('energyYear')} kWh)")
    print(f"Integrated Load:  {tot_ld:.1f} kWh")
    print(f"Integrated Grid:  {tot_gr:.1f} kWh")
    print(f"Inverter Total:   {d0.get('energyTotal')} kWh (lifetime)")


if __name__ == "__main__":
    main()
