"""Zero-dependency smoke & regression tests for the Solar Monitor backend."""

from __future__ import annotations

import sys
import tempfile
import time
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from auth import AuthManager, hash_password, is_trusted_proxy, verify_password  # noqa: E402
from collector import EybondCollector  # noqa: E402
from server import AppContext, Broadcaster, SnapshotCache, load_release_info, make_handler  # noqa: E402
from features import EventMonitor, SolarForecast  # noqa: E402
from home_hub import HomeHubManager  # noqa: E402
from storage import SolarStorage  # noqa: E402


class BackendSmokeTests(unittest.TestCase):
    def test_password_and_session_auth(self) -> None:
        pw_hash = hash_password("s3cr3t-solar-pass")
        self.assertTrue(verify_password("s3cr3t-solar-pass", pw_hash))
        self.assertFalse(verify_password("wrong-pass", pw_hash))

        mgr = AuthManager(
            username="admin",
            password_hash=pw_hash,
            api_token="static-token",
            session_secret="test-secret-key",
            lan_bypass=False,
        )
        self.assertTrue(mgr.enabled)
        self.assertTrue(mgr.verify_credentials("admin", "s3cr3t-solar-pass"))
        self.assertFalse(mgr.verify_credentials("admin", "bad"))
        issued = mgr.issue_session_token()
        self.assertTrue(
            mgr.authorize_request(
                client_ip="100.64.0.1",
                auth_header=f"Bearer {issued['token']}",
                query_token="",
                forwarded_for="",
            )
        )

    def test_lan_bypass_disabled_when_proxied(self) -> None:
        mgr = AuthManager(
            username="admin",
            password_hash=hash_password("pw-123456789"),
            session_secret="k",
            lan_bypass=True,
        )
        # Direct private LAN client allowed when lan_bypass=True
        self.assertTrue(mgr.authorize_request("192.168.1.50", "", "", ""))
        # Any reverse-proxy header disables lan_bypass
        self.assertFalse(mgr.authorize_request("127.0.0.1", "", "", "203.0.113.5"))
        self.assertFalse(mgr.authorize_request("127.0.0.1", "", "", "", proxied=True))
        # Tailscale CGNAT is never treated as private LAN
        self.assertFalse(mgr.authorize_request("100.64.1.2", "", "", ""))

    def test_trusted_proxy_matching(self) -> None:
        self.assertTrue(is_trusted_proxy("127.0.0.1", ["127.0.0.1", "::1"]))
        self.assertTrue(is_trusted_proxy("::ffff:127.0.0.1", ["127.0.0.1", "::1"]))
        self.assertTrue(is_trusted_proxy("10.0.0.5", ["10.0.0.0/24"]))
        self.assertFalse(is_trusted_proxy("203.0.113.5", ["127.0.0.1", "::1"]))

    def test_login_lockout_per_client_and_global(self) -> None:
        from auth import GLOBAL_MAX_FAILED_ATTEMPTS, MAX_FAILED_ATTEMPTS

        mgr = AuthManager(username="admin", password_hash=hash_password("pw-123456789"), session_secret="k")
        for _ in range(MAX_FAILED_ATTEMPTS):
            self.assertEqual(mgr.is_locked_out("1.1.1.1"), 0)
            mgr.record_failure("1.1.1.1")
        self.assertGreater(mgr.is_locked_out("1.1.1.1"), 0)
        self.assertEqual(mgr.is_locked_out("2.2.2.2"), 0)  # other clients unaffected

        # Rotating client identifiers must not allow unlimited guessing.
        mgr2 = AuthManager(username="admin", password_hash=hash_password("pw-123456789"), session_secret="k")
        for i in range(GLOBAL_MAX_FAILED_ATTEMPTS):
            self.assertEqual(mgr2.is_locked_out(f"10.0.0.{i}"), 0)
            mgr2.record_failure(f"10.0.0.{i}")
        self.assertGreater(mgr2.is_locked_out("203.0.113.9"), 0)

    def test_release_info_resolves_without_error(self) -> None:
        info = load_release_info()
        self.assertIn("sha", info)
        self.assertIn("branch", info)

    def test_storage_diagnostics_pipeline(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "test_solar.db"
            store = SolarStorage(str(db_path))
            try:
                now = int(time.time()) - 3600
                for i in range(60):
                    ts = now + i * 30
                    pv1_w = 1800 if i < 30 else 900
                    pv2_w = 2100
                    store.record_sample(
                        {
                            "ts": ts,
                            "mode": 4,
                            "mode_label": "Battery",
                            "pv_w": pv1_w + pv2_w,
                            "pv1_w": pv1_w,
                            "pv1_v": 252.0 if i < 30 else 160.0,
                            "pv1_a": round(pv1_w / 252.0, 2),
                            "pv2_w": pv2_w,
                            "pv2_v": 295.0,
                            "pv2_a": round(pv2_w / 295.0, 2),
                            "pv_chg_w": 1500,
                            "pv_chg_a": 28.0,
                            "bat_w": 1200 if i % 2 == 0 else -800,
                            "bat_v": 53.4 if i % 2 == 0 else 52.8,
                            "bat_a": 22.5 if i % 2 == 0 else -15.1,
                            "bat_soc": min(100, 40 + i // 2),
                            "load_w": 1500,
                            "load_va": 1550,
                            "load_pct": 14,
                            "out_v": 230.0,
                            "out_a": 6.5,
                            "out_hz": 50.0,
                            "grid_w": 0,
                            "grid_v": 229.0,
                            "grid_a": 0.0,
                            "grid_hz": 50.0,
                            "inv_w": 1500,
                            "t_inv": 38,
                            "t_dc": 36,
                            "t_pv": 35,
                            "day_kwh": 12.4,
                            "fault": 0,
                            "warning": 0,
                            "rtt_ms": 180,
                        }
                    )

                hist = store.get_history("day")
                self.assertEqual(hist["range"], "day")
                self.assertEqual(len(hist["buckets"]), 24)

                planner = store.get_load_planner_profile(days=7, spike_max_min=10)
                self.assertTrue(planner["ok"])
                self.assertEqual(len(planner["hourly_profile"]), 24)

                bat = store.get_battery_health_diagnostics(nominal_kwh=10.0)
                self.assertTrue(bat["ok"])
                self.assertIn("dcir", bat)
                self.assertIn("efficiency", bat)
                self.assertIn("guardian", bat)
                self.assertIn("low_soc_watch", bat["guardian"])
                self.assertIn("throughput_mwh", bat["lifecycle"])

                mppt = store.get_mppt_diagnostics(days=7, kwp=5.0)
                self.assertTrue(mppt["ok"])
                self.assertIn("topology", mppt)
                self.assertIn("soiling", mppt)
                self.assertIn("status", mppt["soiling"])

                # Verify non-blocking daily SQLite backup & maintenance
                ran = store.maybe_run_maintenance(min_interval_s=0.0, keep_backups=3)
                self.assertTrue(ran)
                stats = store.db_stats()
                self.assertIsNotNone(stats["last_backup"])
                self.assertEqual(stats["last_backup"]["count"], 1)
            finally:
                store.close()

    def test_grid_restore_waits_for_inverter_transfer(self) -> None:
        class FakeStorage:
            def __init__(self) -> None:
                self.events: list[tuple[str, dict]] = []

            def record_event(self, ts, kind, sev, title, msg, **kw) -> None:  # type: ignore[no-untyped-def]
                self.events.append((kind, kw))

        st = FakeStorage()
        em = EventMonitor(st)
        t = 1000

        def feed(grid_v: float, mode: int, grid_w: float = 0.0, n: int = 1) -> None:
            nonlocal t
            for _ in range(n):
                t += 3
                em.process_sample({"ts": t, "grid_v": grid_v, "grid_hz": 49.7, "mode": mode, "grid_w": grid_w, "bat_soc": 30, "load_w": 300})

        feed(240, 2, 100, 3)
        feed(0, 3, 0, 3)
        self.assertEqual(em.grid_state, "down")
        feed(240, 3, 0, 5)  # voltage back, inverter still on battery
        self.assertEqual(em.grid_state, "qualifying")
        self.assertTrue(em.grid_outage_active)
        feed(0, 3, 0, 3)  # grid drops mid-qualification
        self.assertEqual(em.grid_state, "down")
        self.assertEqual(em.grid_restarts, 1)
        feed(240, 3, 0, 5)
        self.assertEqual([k for k, _ in st.events if k.startswith("grid")], ["grid_outage"])
        feed(240, 2, 20, 2)  # inverter transfers to line mode
        self.assertFalse(em.grid_outage_active)
        self.assertEqual([k for k, _ in st.events if k.startswith("grid")], ["grid_outage", "grid_restored"])

    def test_snapshot_cache_and_compact_broadcaster(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "cache_test.db"
            store = SolarStorage(str(db_path))
            try:
                cache = SnapshotCache(store, meta_ttl_s=60.0)
                cache.push_sample({"ts": 1000, "pv_w": 500, "bat_soc": 70})
                cache.push_sample({"ts": 1001, "pv_w": 600, "bat_soc": 70})
                self.assertEqual(len(cache.get_recent(limit=60)), 2)

                _, refreshed_first = cache.get_meta()
                _, refreshed_second = cache.get_meta()
                self.assertTrue(refreshed_first)
                self.assertFalse(refreshed_second)

                cache.invalidate_meta()
                _, refreshed_after = cache.get_meta()
                self.assertTrue(refreshed_after)

                b = Broadcaster()
                q_full = b.subscribe(compact=False)
                q_compact = b.subscribe(compact=True)
                b.publish_sample({"big": True, "sample": {"ts": 1001}}, {"sample": {"ts": 1001}})
                self.assertIn('"big":true', q_full.get_nowait())
                compact_msg = q_compact.get_nowait()
                self.assertNotIn('"big"', compact_msg)
                self.assertIn('"ts":1001', compact_msg)
            finally:
                store.close()

    def test_http_smart_cors_and_input_hardening(self) -> None:
        import http.client
        import json
        import threading
        from http.server import ThreadingHTTPServer

        with tempfile.TemporaryDirectory() as tmp:
            store = SolarStorage(str(Path(tmp) / "http_test.db"))
            try:
                collector = EybondCollector(battery_kwh=12.5, inverter_label="Demo 8 kW Hybrid")
                forecast = SolarForecast(lat=51.5072, lon=-0.1276, city="London", array_kwp=6.0, storage=store)
                events = EventMonitor(store)
                cache = SnapshotCache(store, meta_ttl_s=60.0)
                broadcaster = Broadcaster()

                # 1) Auth OFF + empty cors_origins => NO CORS headers; invalid numeric query => 400; /api/live exposes system
                ctx_noauth = AppContext(
                    collector, store, broadcaster, events, forecast,
                    AuthManager(username="admin"), cache, cors_origins=[], trusted_proxies=["127.0.0.1", "::1"],
                )
                srv1 = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(ctx_noauth))
                t1 = threading.Thread(target=srv1.serve_forever, daemon=True)
                t1.start()
                try:
                    c = http.client.HTTPConnection("127.0.0.1", srv1.server_port, timeout=5)
                    c.request("GET", "/api/live", headers={"Origin": "https://evil.example"})
                    r = c.getresponse()
                    body = json.loads(r.read().decode("utf-8"))
                    self.assertEqual(r.status, 200)
                    self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
                    self.assertEqual(body["system"]["battery_kwh"], 12.5)
                    self.assertEqual(body["system"]["array_kwp"], 6.0)
                    self.assertEqual(body["system"]["inverter_label"], "Demo 8 kW Hybrid")

                    # Bad numeric query params => 400
                    for bad_path in (
                        "/api/events?limit=abc",
                        "/api/forecast?lat=notanumber",
                        "/api/mppt?days=xyz",
                        "/api/series?step=bad",
                        "/api/planner?days=bad",
                        "/api/battery-health?nominal_kwh=nan",
                    ):
                        c.request("GET", bad_path)
                        rb = c.getresponse()
                        rb.read()
                        self.assertEqual(rb.status, 400, f"Expected 400 for {bad_path}")
                    c.close()
                finally:
                    srv1.shutdown()
                    srv1.server_close()

                # 2) Auth ON + empty cors_origins => ACAO:* without PNA; oversized POST => 413; bad Content-Length => 400
                auth_on = AuthManager(username="admin", password_hash=hash_password("strong-pass-123"), session_secret="s")
                ctx_auth = AppContext(
                    collector, store, broadcaster, events, forecast,
                    auth_on, cache, cors_origins=[], trusted_proxies=["127.0.0.1", "::1"],
                )
                srv2 = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(ctx_auth))
                t2 = threading.Thread(target=srv2.serve_forever, daemon=True)
                t2.start()
                try:
                    c = http.client.HTTPConnection("127.0.0.1", srv2.server_port, timeout=5)
                    c.request("GET", "/api/health", headers={"Origin": "https://dash.vercel.app"})
                    r = c.getresponse()
                    r.read()
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.getheader("Access-Control-Allow-Origin"), "*")
                    self.assertIsNone(r.getheader("Access-Control-Allow-Private-Network"))

                    # Oversized POST /api/login => 413
                    c.request("POST", "/api/login", body=b"x" * 5000, headers={"Content-Type": "application/json"})
                    r = c.getresponse()
                    r.read()
                    self.assertEqual(r.status, 413)
                    c.close()
                finally:
                    srv2.shutdown()
                    srv2.server_close()

                # 3) Explicit cors_origins allowlist => exact match + Vary: Origin + PNA; unlisted => no CORS
                ctx_allow = AppContext(
                    collector, store, broadcaster, events, forecast,
                    AuthManager(username="admin"), cache,
                    cors_origins=["https://allowed.example"],
                )
                srv3 = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(ctx_allow))
                t3 = threading.Thread(target=srv3.serve_forever, daemon=True)
                t3.start()
                try:
                    c = http.client.HTTPConnection("127.0.0.1", srv3.server_port, timeout=5)
                    c.request("OPTIONS", "/api/live", headers={"Origin": "https://allowed.example"})
                    r = c.getresponse()
                    r.read()
                    self.assertEqual(r.getheader("Access-Control-Allow-Origin"), "https://allowed.example")
                    self.assertEqual(r.getheader("Access-Control-Allow-Private-Network"), "true")
                    self.assertIn("Origin", r.getheader("Vary") or "")

                    c.request("OPTIONS", "/api/live", headers={"Origin": "https://blocked.example"})
                    r2 = c.getresponse()
                    r2.read()
                    self.assertIsNone(r2.getheader("Access-Control-Allow-Origin"))
                    c.close()
                finally:
                    srv3.shutdown()
                    srv3.server_close()
            finally:
                store.close()

    def test_home_hub_local_crud_without_optional_deps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            hub = HomeHubManager(tmp)
            try:
                ov = hub.get_overview()
                self.assertTrue(ov["ok"])
                self.assertFalse(ov["linked"])
                self.assertEqual(ov["hubs"], [])

                # Seed a synthetic hub and test local remote + button CRUD
                with hub._db_lock:
                    hub._conn.execute(
                        "INSERT INTO ir_hubs (id, name, ip, local_key, version, control_type, online, last_seen_ts) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        ("hub1", "Lounge", "192.168.18.100", "0123456789abcdef", 3.3, 1, 1, 1000),
                    )
                    hub._conn.execute(
                        "INSERT INTO cloud_remotes (id, name, room, category, online, hidden) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        ("rem1", "Air", "Lounge", "infrared_ac", 1, 0),
                    )
                    hub._conn.commit()

                meta = hub.update_cloud_remote_meta("rem1", custom_name="Main Lounge AC", room="Lounge", hidden=False)
                self.assertTrue(meta["ok"])

                created = hub.create_local_remote(name="Lounge TV", hub_id="hub1", room="Lounge", category="tv")
                self.assertTrue(created["ok"])
                btn = hub.add_local_button(
                    remote_id=created["id"],
                    label="Power",
                    base64_code="AAAAAQIDBAUGBwg=",
                    icon="power",
                )
                self.assertTrue(btn["ok"])

                ov2 = hub.get_overview()
                self.assertEqual(len(ov2["hubs"]), 1)
                self.assertTrue(ov2["hubs"][0]["has_local_key"])
                self.assertNotIn("local_key", ov2["hubs"][0])  # Never expose raw local_key to API
                self.assertEqual(ov2["cloud_remotes"][0]["display_name"], "Main Lounge AC")
                self.assertEqual(len(ov2["local_remotes"][0]["buttons"]), 1)

                hub.delete_local_button(btn["id"])
                hub.delete_local_remote(created["id"])
                self.assertEqual(hub.get_overview()["local_remotes"], [])
            finally:
                hub.close()


if __name__ == "__main__":
    unittest.main()
