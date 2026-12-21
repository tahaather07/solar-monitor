"""Day-to-day intelligence: Grid Outage / Event detector, ntfy phone push, and Open-Meteo Solar Forecast."""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.request
from datetime import datetime
from typing import Any

log = logging.getLogger("solar.features")


class EventMonitor:
    """Tracks live state transitions (grid outages, low battery, high load, faults) and sends optional ntfy alerts."""

    def __init__(self, storage: Any, ntfy_topic: str = "", low_soc_threshold: int = 20, high_load_w: float = 8000.0) -> None:
        self.storage = storage
        self.ntfy_topic = (ntfy_topic or "").strip()
        self.low_soc_threshold = int(low_soc_threshold)
        self.high_load_w = float(high_load_w)

        self._grid_down_since: int | None = None
        self._grid_low_streak = 0
        self._grid_ok_streak = 0
        self._grid_state: str | None = None  # None (on grid) | "down" | "qualifying"
        self._grid_seen_since: int | None = None
        self._grid_restarts = 0
        self._last_mode: int | None = None
        self._low_soc_alerted = False
        self._high_load_alerted = False
        self._last_fault = 0

    def _notify(self, title: str, message: str, priority: str = "default", tags: str = "zap") -> None:
        if not self.ntfy_topic:
            return
        url = f"https://ntfy.sh/{self.ntfy_topic}"

        def _send() -> None:
            try:
                req = urllib.request.Request(
                    url,
                    data=message.encode("utf-8"),
                    headers={"Title": title, "Priority": priority, "Tags": tags},
                    method="POST",
                )
                urllib.request.urlopen(req, timeout=8).close()
            except Exception as e:
                log.debug("ntfy push failed: %s", e)

        threading.Thread(target=_send, daemon=True).start()

    @property
    def grid_outage_active(self) -> bool:
        return self._grid_down_since is not None

    @property
    def grid_down_since(self) -> int | None:
        return self._grid_down_since

    @property
    def grid_state(self) -> str | None:
        return self._grid_state

    @property
    def grid_seen_since(self) -> int | None:
        return self._grid_seen_since

    @property
    def grid_restarts(self) -> int:
        return self._grid_restarts

    def grid_outage_payload(self) -> dict[str, Any]:
        return {
            "active": self.grid_outage_active,
            "since": self._grid_down_since,
            "state": self._grid_state,
            "grid_seen_since": self._grid_seen_since,
            "restarts": self._grid_restarts,
        }

    # Inverter waits ~90 s of stable grid before transferring; give up waiting for the mode flip after this long.
    GRID_QUALIFY_TIMEOUT_S = 240

    def process_sample(self, s: dict[str, Any]) -> None:
        ts = int(s.get("ts") or time.time())
        grid_v = float(s.get("grid_v") or 0.0)
        soc = s.get("bat_soc")
        load_w = float(s.get("load_w") or 0.0)
        mode = s.get("mode")
        fault = int(s.get("fault") or 0)

        # 1. Grid outage detection. "Restored" means the inverter actually transferred to the grid
        # (line mode / grid draw), not merely that mains voltage reappeared: the inverter first
        # qualifies the grid (~90 s of stable V/Hz) while still running on battery.
        if grid_v < 100.0:
            self._grid_low_streak += 1
            self._grid_ok_streak = 0
            if self._grid_low_streak == 2:
                if self._grid_down_since is None:
                    self._grid_down_since = ts
                    self._grid_state = "down"
                    self._grid_restarts = 0
                    msg = f"Utility grid lost (0 V). Running on battery ({soc}% SOC, {int(load_w)} W load)."
                    self.storage.record_event(ts, "grid_outage", "warning", "Grid Outage Started", msg)
                    self._notify("Grid Outage Started", msg, priority="high", tags="warning,zap")
                elif self._grid_state == "qualifying":
                    self._grid_state = "down"
                    self._grid_seen_since = None
                    self._grid_restarts += 1
        else:
            self._grid_ok_streak += 1
            self._grid_low_streak = 0
            if self._grid_down_since is not None and self._grid_ok_streak >= 2:
                if self._grid_state != "qualifying":
                    self._grid_state = "qualifying"
                    self._grid_seen_since = ts
                seen = self._grid_seen_since or ts
                qualify_s = max(0, ts - seen)
                on_grid = mode == 2 or float(s.get("grid_w") or 0.0) > 20.0
                if on_grid or qualify_s >= self.GRID_QUALIFY_TIMEOUT_S:
                    dur_s = max(1, ts - self._grid_down_since)
                    h, m = dur_s // 3600, (dur_s % 3600) // 60
                    dur_str = f"{h}h {m}m" if h > 0 else f"{m}m {dur_s % 60}s"
                    extra = f" Inverter took {qualify_s}s to connect"
                    if self._grid_restarts:
                        extra += f" ({self._grid_restarts} grid dropout{'s' if self._grid_restarts != 1 else ''} restarted the wait)"
                    extra += f"; grid {grid_v:.0f} V / {float(s.get('grid_hz') or 0.0):.2f} Hz."
                    msg = f"Utility grid restored ({grid_v:.1f} V) after {dur_str}.{extra}"
                    self.storage.record_event(ts, "grid_restored", "success", "Grid Restored", msg, duration_s=dur_s)
                    self._notify("Grid Restored", msg, priority="default", tags="white_check_mark,zap")
                    self._grid_down_since = None
                    self._grid_state = None
                    self._grid_seen_since = None

        # 2. Low battery alert (with 5% hysteresis)
        if soc is not None:
            if soc <= self.low_soc_threshold and not self._low_soc_alerted:
                self._low_soc_alerted = True
                msg = f"Battery dropped to {soc}% ({s.get('bat_v')} V, {int(load_w)} W load)."
                self.storage.record_event(ts, "low_battery", "warning", f"Low Battery ({soc}%)", msg)
                self._notify(f"Low Battery: {soc}%", msg, priority="high", tags="battery,warning")
            elif soc >= self.low_soc_threshold + 5:
                self._low_soc_alerted = False

        # 3. High load warning (with hysteresis)
        if load_w >= self.high_load_w and not self._high_load_alerted:
            self._high_load_alerted = True
            msg = f"House load reached {load_w / 1000:.2f} kW ({s.get('load_pct')}%)."
            self.storage.record_event(ts, "high_load", "warning", "High House Load", msg)
            self._notify("High House Load", msg, priority="high", tags="fire,zap")
        elif load_w < self.high_load_w * 0.85:
            self._high_load_alerted = False

        # 4. Operating mode transitions (skip initial boot sample)
        if mode is not None:
            if self._last_mode is not None and mode != self._last_mode:
                lbl = s.get("mode_label") or f"Mode {mode}"
                self.storage.record_event(ts, "mode_change", "info", f"Switched to {lbl}", f"Inverter mode changed to {lbl} (SOC {soc}%, Load {int(load_w)} W).")
            self._last_mode = mode

        # 5. Inverter fault code
        if fault != 0 and fault != self._last_fault:
            msg = f"Inverter reported fault code {fault} (warning {s.get('warning', 0)})."
            self.storage.record_event(ts, "fault", "danger", f"Inverter Fault {fault}", msg)
            self._notify(f"Inverter Fault {fault}", msg, priority="urgent", tags="rotating_light")
        self._last_fault = fault


class SolarForecast:
    """Free Open-Meteo hourly solar irradiance & tomorrow's kWh estimator (zero API key).

    Self-calibrates the rooftop Performance Ratio (PR) against the last 14 clear/partly-cloudy
    days in SQLite using a single combined Open-Meteo call (`past_days=14&forecast_days=3`).
    """

    DEFAULT_PR = 0.72

    def __init__(
        self,
        lat: float = 51.5072,
        lon: float = -0.1276,
        city: str = "London",
        array_kwp: float = 5.0,
        storage: Any = None,
    ) -> None:
        self.lat = lat
        self.lon = lon
        self.city = city
        self.array_kwp = array_kwp
        self.storage = storage
        self._lock = threading.Lock()
        self._cache: dict[str, Any] | None = None
        self._cache_ts: float = 0.0

    def get(self, lat: float | None = None, lon: float | None = None, city: str | None = None, array_kwp: float | None = None) -> dict[str, Any]:
        use_lat = self.lat if lat is None else float(lat)
        use_lon = self.lon if lon is None else float(lon)
        use_city = self.city if not city else str(city)
        use_kwp = self.array_kwp if array_kwp is None else max(1.0, float(array_kwp))

        same_cfg = (
            abs(use_lat - self.lat) < 0.01
            and abs(use_lon - self.lon) < 0.01
            and abs(use_kwp - self.array_kwp) < 0.1
        )
        with self._lock:
            if same_cfg and self._cache and (time.time() - self._cache_ts) < 1800:
                return dict(self._cache)

        past_param = "&past_days=14" if self.storage is not None else ""
        url = (
            f"https://api.open-meteo.com/v1/forecast?latitude={use_lat:.4f}&longitude={use_lon:.4f}"
            "&hourly=shortwave_radiation,cloud_cover,temperature_2m"
            "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunshine_duration"
            f"&timezone=auto{past_param}&forecast_days=3"
        )
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "SolarMonitor/1.0"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            return {"ok": False, "error": str(e)}

        hourly = raw.get("hourly") or {}
        times = hourly.get("time") or []
        rad_ghi = hourly.get("shortwave_radiation") or []
        clouds = hourly.get("cloud_cover") or []
        temps = hourly.get("temperature_2m") or []
        daily = raw.get("daily") or {}
        daily_times = daily.get("time") or []
        daily_sunshine = daily.get("sunshine_duration") or []
        sunshine_by_day = {
            daily_times[i]: round(float(daily_sunshine[i] or 0.0) / 3600.0, 1)
            for i in range(min(len(daily_times), len(daily_sunshine)))
        }

        now = datetime.now()
        today_str = now.strftime("%Y-%m-%d")

        # Pass 1: Compute PR=1.0 theoretical kWh per day (past + future) so we can auto-calibrate PR
        raw_days: dict[str, dict[str, Any]] = {}
        for idx, t_str in enumerate(times):
            d_str = t_str[:10]
            hr = int(t_str[11:13]) if len(t_str) >= 13 else 0
            r_wm2 = max(0.0, float(rad_ghi[idx] or 0.0)) if idx < len(rad_ghi) else 0.0
            c_pct = float(clouds[idx] or 0.0) if idx < len(clouds) else 0.0
            t_c = float(temps[idx] or 0.0) if idx < len(temps) else 25.0
            t_cell = t_c + 0.028 * r_wm2
            temp_factor = max(0.76, min(1.04, 1.0 - 0.0035 * (t_cell - 25.0)))
            theo_kwh = (r_wm2 / 1000.0) * use_kwp * temp_factor

            acc = raw_days.setdefault(
                d_str,
                {"theo_kwh": 0.0, "day_clouds": [], "max_temp": -99.0, "min_temp": 99.0, "hours": []},
            )
            acc["theo_kwh"] += theo_kwh
            if r_wm2 > 40:
                acc["day_clouds"].append(c_pct)
            acc["max_temp"] = max(acc["max_temp"], t_c)
            acc["min_temp"] = min(acc["min_temp"], t_c)
            acc["hours"].append((hr, theo_kwh, c_pct, t_c))

        # Auto-calibrate PR from actual SQLite daily yields on clear/partly-cloudy completed days
        base_pr = self.DEFAULT_PR
        cal_source = "default"
        cal_days = 0
        accuracy_pct: float | None = None

        if self.storage is not None:
            try:
                actual_by_day = self.storage.get_daily_pv_history(days=15)
                ratios: list[float] = []
                matched: list[tuple[float, float]] = []
                for d_str, a in raw_days.items():
                    if d_str >= today_str:
                        continue
                    act = actual_by_day.get(d_str)
                    if not act or act.get("pv_kwh", 0.0) < 2.0 or act.get("hours", 0.0) < 6:
                        continue
                    theo = a["theo_kwh"]
                    avg_c = sum(a["day_clouds"]) / max(1, len(a["day_clouds"])) if a["day_clouds"] else 100.0
                    if theo >= 4.0 and avg_c <= 65.0:
                        r = act["pv_kwh"] / theo
                        if 0.35 <= r <= 1.05:
                            ratios.append(r)
                            matched.append((act["pv_kwh"], theo))
                if len(ratios) >= 3:
                    ratios.sort()
                    med_pr = ratios[len(ratios) // 2]
                    base_pr = round(max(0.45, min(0.92, med_pr)), 3)
                    cal_source = "auto"
                    cal_days = len(ratios)
                    errs = [
                        abs((theo * base_pr) - act_kwh) / max(0.5, act_kwh)
                        for act_kwh, theo in matched
                    ]
                    errs.sort()
                    med_err = errs[len(errs) // 2]
                    accuracy_pct = round(max(0.0, min(100.0, (1.0 - med_err) * 100.0)), 1)
            except Exception as e:
                log.debug("Forecast auto-calibration skipped: %s", e)

        # Pass 2: Build calibrated 3-day forecast (today + next 2 days)
        rem_today_kwh = 0.0
        days_out = []
        future_dates = [d for d in sorted(raw_days.keys()) if d >= today_str][:3]
        for d_str in future_dates:
            a = raw_days[d_str]
            est_total = 0.0
            peak_kw = 0.0
            hours_out = []
            for hr, theo_kwh, c_pct, t_c in a["hours"]:
                est_kwh = theo_kwh * base_pr
                est_total += est_kwh
                if est_kwh > peak_kw:
                    peak_kw = est_kwh
                hours_out.append({"hour": hr, "kwh": round(est_kwh, 2), "cloud": int(round(c_pct)), "temp": round(t_c, 1)})
                if d_str == today_str and hr >= now.hour:
                    rem_today_kwh += est_kwh

            avg_c = round(sum(a["day_clouds"]) / max(1, len(a["day_clouds"]))) if a["day_clouds"] else 0
            if avg_c < 20:
                cond = "Clear Sun"
            elif avg_c < 50:
                cond = "Partly Cloudy"
            elif avg_c < 80:
                cond = "Mostly Cloudy"
            else:
                cond = "Overcast"
            days_out.append(
                {
                    "date": d_str,
                    "est_kwh": round(est_total, 1),
                    "peak_kw": round(peak_kw, 2),
                    "cloud_pct": avg_c,
                    "condition": cond,
                    "max_temp": round(a["max_temp"], 1) if a["max_temp"] > -90 else None,
                    "min_temp": round(a["min_temp"], 1) if a["min_temp"] < 90 else None,
                    "sunshine_hrs": sunshine_by_day.get(d_str),
                    "hours": hours_out,
                }
            )

        tmrw = days_out[1] if len(days_out) > 1 else (days_out[0] if days_out else {})
        advice = "Good solar day ahead — normal battery use is fine."
        if tmrw.get("est_kwh", 0) < 10.0:
            advice = "Cloudy tomorrow — consider conserving battery tonight."
        elif tmrw.get("est_kwh", 0) >= 18.0:
            advice = "Strong sun tomorrow — plenty of surplus to recharge your battery bank."

        result = {
            "ok": True,
            "city": use_city,
            "lat": use_lat,
            "lon": use_lon,
            "array_kwp": use_kwp,
            "remaining_today_kwh": round(rem_today_kwh, 1),
            "calibrated_pr": base_pr,
            "default_pr": self.DEFAULT_PR,
            "calibration_source": cal_source,
            "calibration_days": cal_days,
            "accuracy_pct": accuracy_pct,
            "days": days_out,
            "advice": advice,
            "updated_at": int(time.time()),
        }
        with self._lock:
            self.lat, self.lon, self.city, self.array_kwp = use_lat, use_lon, use_city, use_kwp
            self._cache = result
            self._cache_ts = time.time()
        return result
