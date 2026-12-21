# Solara — Local Solar Inverter Monitor

Self-hosted, strictly **read-only** live solar inverter and LiFePO4 battery telemetry dashboard for EyeBond / SmartESS Wi-Fi data loggers (`Protocol 3`). Powered by a zero-dependency Python 3 backend and an Apple Liquid Glass React PWA frontend.

> **Read-Only & Unofficial Disclaimer**
> - **Strictly Read-Only:** Solara only uses the non-persistent UDP `58899` local-callback trigger (`set>server=<ip>:<port>;`), EyeBond collector queries (`FC=2`), and Modbus Holding Register reads (`FC=03` via EyeBond `FC=4`). It **never** sends collector configuration writes (`FC=3`) or Modbus write commands (`0x06` / `0x10`).
> - **Unofficial Project:** This is an independent open-source project and is **not affiliated with, endorsed by, or supported by EyeBond, SmartESS, DessMonitor, or any inverter manufacturer**. Use at your own risk.

---

## Features

### Real-Time Telemetry & Liquid Glass UI
- **1–2s Live Telemetry (Compact SSE):** Streams real-time inverter and battery updates over Server-Sent Events (`/api/stream?mode=compact`) with an in-memory snapshot cache, gzip JSON responses, and mobile background-pause / instant-resume support.
- **2.5D Solar Home & Bus Schematic Hub:** Interactive architectural power-flow canvas with live particle streams (Solar PV, Battery, Utility Grid, Home Load, Inverter) plus a zero-crossing orthogonal single-line bus schematic and clickable **Node Detail Drawers**.
- **Liquid Battery Tank & Sun Path Arc:** Animated battery reserve gauge with live SOC / reserve / cutoff markers and a zero-dependency NOAA solar elevation & sunrise/sunset trajectory arc.
- **Command Palette (`⌘K` / `Ctrl+K`) & Wall-Mount Kiosk Mode:** Instant keyboard navigation, CSV export, Screen Wake Lock, and a high-contrast ambient fullscreen wall-mount display.

### Deep Hardware & Energy Diagnostics
- **Battery Health Diagnostics (DCIR, OLS Capacity & Closed-Loop RTE):**
  - **DC Internal Resistance (DCIR):** Step-load $\Delta V / \Delta I$ median tracking across high-current transitions at constant SOC.
  - **Effective Capacity (OLS Regression):** Extracts monotonic high-SNR charge/discharge legs and regresses trapezoidal Wh/Ah against SOC to estimate true pack health.
  - **Closed-Loop Round-Trip & Voltage Efficiency:** Measures system RTE across matched-SOC cycles alongside pure electrochemical voltage efficiency.
  - **LiFePO4 Battery Guardian:** Tracks days since last full top-balance (`>=99% SOC` / `>=55.2V`) and monitors low-SOC (`<25%`) voltage sag under load.
- **Dual-MPPT String Diagnostics & Soiling Index:**
  - Automatically infers string panel topology from 90th-percentile MPP voltages and normalizes both strings to **W/panel** for apples-to-apples comparison.
  - Detects recurring time-of-day shading windows, bypass-diode activation collapses, and estimated shading kWh losses.
  - Tracks clear-sky benchmark peaks to estimate panel dust/soiling loss and recommend washing.
- **Sunrise Energy Planner:**
  - Builds a spike-filtered 7-day / 30-day hourly baseline load profile (separating short high-wattage bursts from steady overnight draw).
  - Simulates hour-by-hour battery SOC through sunrise or morning solar crossover with an interactive appliance load budgeter.
- **AC Oscilloscope & Thermal Studio:** Real-time AC grid vs. inverter output waveform monitor, power factor gauge, and 3-stage thermal sensors (inverter, DC-DC, MPPT).

### Forecasting, History & Reliability
- **Self-Calibrating 3-Day Solar Forecast:** Uses free, zero-API-key Open-Meteo solar irradiance data (`past_days=14&forecast_days=3`) and automatically calibrates your rooftop Performance Ratio (PR) against your own SQLite daily PV history.
- **SQLite History, Energy Sankey & Calendar Heatmap:** Stores raw 2-second samples alongside permanent hourly/daily/monthly/yearly rollups, pinch-to-zoom sub-hour charts, Energy Flow Sankey breakdown, calendar heatmap, Time-of-Use peak tariff & ROI payback ledger, CSV export, and automatic daily WAL checkpointing + rotating gzip backups (`keep=7`).
- **Grid Outage Qualification & Alerts:** Debounced utility outage detection (waiting for inverter line-mode transfer so brief grid flickers don't false-clear outages), event log, live browser toasts/chimes, and optional [ntfy.sh](https://ntfy.sh) push alerts.
- **Automatic Logger Discovery:** Rediscovers your EyeBond Wi-Fi logger across your `/24` LAN subnet automatically after router DHCP IP changes.
- **Self-Hosted Auth & Security:** Salted `PBKDF2-SHA256` (200,000 iterations) passwords, `HMAC-SHA256` 30-day session tokens, per-IP + global login lockout with trusted-proxy right-to-left `X-Forwarded-For` parsing, strict proxy-header checks on `lan_bypass_auth`, and smart CORS policy.

---

## Supported Hardware
- Hybrid solar inverters connected via an **EyeBond / SmartESS Wi-Fi logger** speaking **Protocol 3** (Modbus RTU over EyeBond TCP framing, dual-MPPT hybrid inverter register map `171–703`).
- On loggers supporting concurrent sockets (e.g. FW `3.6.8.6`), the SmartESS cloud connection stays live alongside local polling. Stopping `server.py` cleanly releases the local callback socket.

## Tech Stack
- **Backend (`backend/`):** 100% Python 3 standard library (`socket`, `sqlite3`, `http.server`, `hashlib`, `hmac`, `ipaddress`, `gzip`). Zero `pip install` required.
- **Frontend (`frontend/`):** React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Framer Motion + Recharts + Vaul + cmdk + Sonner + Lucide React. Builds to `frontend/dist/` for local LAN serving or deploys cleanly to Vercel.

---

## 1. Quick Start (Local LAN)

### Step 1 — Create your config
Copy the example configuration and customize your system specs:
```bash
cp backend/config.example.json backend/config.json
```
Edit `backend/config.json` to match your battery capacity (`battery_kwh`), roof array size (`array_kwp`), inverter label (`inverter_label`), and forecast location (`forecast_city`, `forecast_lat`, `forecast_lon`). Leaving `logger_ip` blank enables automatic LAN broadcast and subnet discovery on startup.

### Step 2 — Build the frontend
```bash
cd frontend
npm install   # or: bun install
npm run build # or: bun run build
cd ..
```

### Step 3 — Start the backend
```bash
# macOS / Linux (on macOS, use /usr/bin/python3 if macOS Firewall is enabled):
python3 backend/server.py

# Windows:
python backend\server.py
# Or double-click start_windows.bat
```
Open **http://localhost:8080** (or `http://<your-host-ip>:8080` from any device on your local Wi-Fi).

For live frontend hot-reload development (proxies `/api/*` to `http://127.0.0.1:8080`):
```bash
cd frontend && npm run dev
```

---

## 2. Enable Dashboard Authentication

Before exposing Solara on a shared LAN or over the internet, set a login password (minimum 8 characters):
```bash
python3 backend/set_password.py --username admin
```
Passwords are stored as salted `PBKDF2-SHA256` hashes (200,000 iterations) in `backend/config.json` with a generated `session_secret`. On POSIX systems, `config.json` permissions are set to `0600`. Restart `backend/server.py` after updating credentials.

Non-interactive stdin mode and disabling auth:
```bash
python3 backend/set_password.py --username admin --password-stdin
python3 backend/set_password.py --disable
```

---

## 3. Configuration Reference

`backend/config.json` (git-ignored; template in `backend/config.example.json`):

| Key | Default | Description |
| --- | --- | --- |
| `logger_ip` | `""` | Last-known LAN IP of the EyeBond logger. Leave empty to auto-discover via broadcast / subnet scan. |
| `expected_pn` | `""` | Optional 14-char collector PN to pin if you have multiple loggers on the same LAN. |
| `local_ip` | `null` | Override auto-detected local LAN interface IP (usually leave `null`). |
| `callback_port` | `8899` | TCP port the backend listens on for the logger's callback connection. |
| `bind_host` | `"0.0.0.0"` | HTTP server bind address (use `"127.0.0.1"` if only serving through a local reverse proxy). |
| `http_port` | `8080` | HTTP port for the web UI and REST/SSE API. |
| `poll_interval` | `2.0` | Telemetry poll cadence in seconds (`>= 0.8s`). |
| `battery_kwh` | `10.0` | Nominal battery bank capacity in kWh (exposed to the frontend via `/api/live` `system.battery_kwh`). |
| `array_kwp` | `5.0` | Total solar PV array nameplate capacity in kWp (used for forecast & MPPT diagnostics). |
| `inverter_label` | `"Hybrid Inverter (Protocol 3)"` | Display label for your inverter model. |
| `auth_username` | `"admin"` | Dashboard login username (case-insensitive). |
| `password_hash` | `""` | Salted PBKDF2-SHA256 hash created by `backend/set_password.py`. |
| `session_secret` | `""` | Random hex key for signing HMAC-SHA256 session tokens. |
| `lan_bypass_auth` | `false` | When `true`, skips auth for direct private RFC1918 LAN clients (strictly disabled whenever any reverse-proxy header is present or via Tailscale CGNAT). |
| `cors_origins` | `[]` | Explicit CORS origin allowlist (e.g. `["https://your-app.vercel.app"]`). When empty: CORS is **disabled** if auth is OFF (blocks LAN snooping), and defaults to `Access-Control-Allow-Origin: *` (without Private Network Access) if auth is ON so authenticated remote dashboards work out of the box. |
| `trusted_proxies` | `["127.0.0.1", "::1"]` | Proxy IPs/CIDRs trusted to supply `X-Forwarded-For` for login lockout rate limiting (parsed right-to-left). |
| `ntfy_topic` | `""` | Optional `ntfy.sh` topic name for phone push alerts on grid outages, low battery, high load, and faults. |
| `forecast_city` | `"London"` | Display city name for the Open-Meteo solar forecast. |
| `forecast_lat` | `51.5072` | Latitude for Open-Meteo solar irradiance forecast. |
| `forecast_lon` | `-0.1276` | Longitude for Open-Meteo solar irradiance forecast. |

### Environment Variables & CLI Flags
Environment overrides: `SOLAR_LOGGER_IP`, `SOLAR_BIND_HOST`, `SOLAR_HTTP_PORT`, `SOLAR_CALLBACK_PORT`, `SOLAR_POLL_INTERVAL`, `SOLAR_BATTERY_KWH`, `SOLAR_ARRAY_KWP`, `SOLAR_INVERTER_LABEL`, `SOLAR_API_TOKEN`, `SOLAR_CORS_ORIGINS` (comma-separated).

CLI flags (`python3 backend/server.py --help`): `--host`, `--port`, `--logger-ip`, `--local-ip`, `--callback-port`, `--poll`, `--battery-kwh`, `--array-kwp`, `--inverter-label`, `--token`, `--db`.

---

## 4. 24/7 Windows Autostart + Remote Access (Tailscale Funnel + Vercel)

### Always-On Windows Host
1. Install **Python 3** (check *"Add python.exe to PATH"*), **Git**, and optionally **Tailscale**.
2. Clone this repository and set your dashboard password:
   ```powershell
   python backend\set_password.py --username admin
   ```
3. Register the Windows Task Scheduler startup task and Private-profile Firewall rules (PowerShell as Administrator):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install_windows_autostart.ps1
   ```
   This copies `backend\config.example.json` if `backend\config.json` does not exist, opens TCP `8899` and `8080` on the **Private** network profile, and registers a startup task under your current Windows user (`S4U`, Limited privileges). While running on Windows, `server.py` also holds `ES_SYSTEM_REQUIRED` so the display can sleep while keeping telemetry alive.

### Expose Backend over HTTPS with Tailscale Funnel
```powershell
tailscale funnel --bg 8080
tailscale funnel status
```
Note the HTTPS URL printed by Tailscale (e.g. `https://your-host.your-tailnet.ts.net`).

### Deploy Frontend on Vercel (Optional)
1. Import your fork into **Vercel** and set **Root Directory** to `frontend` (Framework Preset: **Vite**).
2. *(Optional)* Set the Vercel environment variable `VITE_API_URL` to your Tailscale Funnel HTTPS URL (e.g. `https://your-host.your-tailnet.ts.net`). If omitted, the app will not trap you on the lock screen — open **System → Remote Connection** to enter your backend URL directly.
3. *(Recommended)* Lock down `cors_origins` in `backend/config.json` to your exact Vercel URL and restart `backend/server.py`:
   ```json
   "cors_origins": ["https://your-solara-app.vercel.app"]
   ```
4. Open your Vercel URL and sign in. On iOS Safari or Android Chrome, use **Add to Home Screen** / **Install App** for the full-screen PWA experience.

### Optional: Automated Backend Release Pipeline (GitHub Actions + Tailscale SSH)
The repository includes `.github/workflows/backend-release.yml` and `scripts/deploy_windows_backend.ps1`:
- On every push/PR touching `backend/**`, GitHub Actions compiles all Python modules and runs `backend/tests/test_smoke.py`.
- For automated atomic deploys to a Windows host over Tailscale SSH (with pre-restart compile checks, `/api/health` SHA verification, and automatic rollback on failure), update the repository guard in `.github/workflows/backend-release.yml` for your fork and configure the GitHub Actions secrets `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET`, `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, and optional `DEPLOY_SSH_KNOWN_HOSTS`.

---

## 5. Optional: Historical Backfill from SmartESS / DessMonitor

If you previously used the SmartESS mobile app and want to backfill historical 5-minute data into `backend/data/solar.db`, an unofficial helper script is included in `backend/import_smartess.py`:

```bash
export SMARTESS_COMPANY_KEY="<your-dessmonitor-company-key>"
export SMARTESS_USER="<your-username>"
python3 backend/import_smartess.py
```
It prompts interactively for your password (or accepts `SMARTESS_PASS` / `--password-file`) and integrates historical 5-minute cloud snapshots into `hourly_rollups` without overwriting newer live local data.

---

## Testing
```bash
python3 -m py_compile backend/*.py
python3 -m unittest discover -s backend/tests -p "test_*.py" -v
```

---

## License

Released under the [MIT License](LICENSE).
