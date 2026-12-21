"""Strictly READ-ONLY EyeBond SMG Protocol 3 local collector daemon.

Uses the non-persistent UDP 58899 local-callback trigger (`set>server=<ip>:<port>;`),
accepts the logger's TCP callback, reads collector metadata (FC=2) and inverter
Modbus Holding Registers (FC=03 via EyeBond FC=4), and never sends any write
command (no FC=3 collector config writes, no Modbus 0x06/0x10 writes).
"""

from __future__ import annotations

import logging
import socket
import struct
import threading
import time
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("solar.collector")

FC_HEARTBEAT = 1
FC_QUERY_COLLECTOR = 2
FC_FORWARD_TO_DEVICE = 4

OPERATING_MODES = {
    0: "Power On",
    1: "Standby",
    2: "Line / Grid",
    3: "Off-Grid · Battery",
    4: "Bypass",
    5: "Charging",
    6: "Fault",
}

OUTPUT_PRIORITIES = {
    0: "UTI (Utility First)",
    1: "SOL (Solar First)",
    2: "SBU (Solar → Batt → Grid)",
    3: "SUB (Solar → Grid → Batt)",
}

CHARGE_PRIORITIES = {
    0: "CSO (Solar First)",
    1: "CUB (Utility First)",
    2: "SNU (Solar & Utility)",
    3: "OSO (Solar Only)",
}

BATTERY_TYPES = {
    0: "AGM",
    1: "Flooded",
    2: "User Defined",
    3: "Lithium (BMS)",
    4: "LiFePO4",
}


def detect_local_ip(target_ip: str) -> str:
    """Detect the local LAN interface IP (falls back cleanly if target_ip is unreachable after DHCP change)."""
    for dest in (target_ip, "1.1.1.1", "8.8.8.8"):
        if not dest:
            continue
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect((dest, 58899))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
        except OSError:
            pass
        finally:
            s.close()
    return "127.0.0.1"


def subnet_broadcast(local_ip: str) -> str:
    parts = local_ip.split(".")
    if len(parts) == 4:
        return f"{parts[0]}.{parts[1]}.{parts[2]}.255"
    return "255.255.255.255"


def encode_header(tid: int, devcode: int, total_len: int, devaddr: int, fcode: int) -> bytes:
    return struct.pack(">HHHBB", tid & 0xFFFF, devcode, total_len - 6, devaddr, fcode)


def decode_header(data: bytes) -> dict[str, int] | None:
    if len(data) < 8:
        return None
    tid, devcode, wire_len, devaddr, fcode = struct.unpack(">HHHBB", data[:8])
    return {
        "tid": tid,
        "devcode": devcode,
        "wire_len": wire_len,
        "total_len": wire_len + 6,
        "devaddr": devaddr,
        "fcode": fcode,
    }


def crc16_modbus(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc >> 1) ^ 0xA001) if (crc & 1) else (crc >> 1)
    return crc


def build_modbus_fc03(slave: int, start: int, count: int) -> bytes:
    """Build a strictly read-only Modbus RTU Function 0x03 (Read Holding Registers) frame."""
    body = struct.pack(">BBHH", slave, 3, start, count)
    return body + struct.pack("<H", crc16_modbus(body))


def build_heartbeat(tid: int, interval: int = 60) -> bytes:
    now = datetime.now(timezone.utc)
    payload = bytes([
        (now.year - 2000) & 0xFF,
        now.month,
        now.day,
        now.hour,
        now.minute,
        now.second,
    ]) + struct.pack(">H", interval)
    return encode_header(tid, 0, 8 + len(payload), 1, FC_HEARTBEAT) + payload


def s16(v: int) -> int:
    return v - 65536 if v >= 32768 else v


class EybondCollector:
    def __init__(
        self,
        *,
        logger_ip: str = "",
        expected_pn: str = "",
        local_ip: str | None = None,
        callback_port: int = 8899,
        poll_interval: float = 1.0,
        battery_kwh: float = 10.0,
        inverter_label: str = "Hybrid Inverter (Protocol 3)",
        cloud_relay: bool = False,
        cloud_host: str = "ess.eybond.com",
        cloud_port: int = 502,
        on_sample: Callable[[dict[str, Any]], None] | None = None,
        on_state_change: Callable[[dict[str, Any]], None] | None = None,
        on_ip_change: Callable[[str, str], None] | None = None,
    ) -> None:
        self.logger_ip = (logger_ip or "").strip()
        self.expected_pn = (expected_pn or "").strip()
        self.local_ip = local_ip or detect_local_ip(self.logger_ip)
        self.callback_port = callback_port
        self.poll_interval = max(0.8, float(poll_interval))
        self.battery_kwh = float(battery_kwh)
        self.inverter_label = (inverter_label or "Hybrid Inverter (Protocol 3)").strip()
        self.cloud_relay = bool(cloud_relay)
        self.cloud_host = cloud_host
        self.cloud_port = int(cloud_port)
        self.on_sample = on_sample
        self.on_state_change = on_state_change
        self.on_ip_change = on_ip_change

        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()
        self._bus_lock = threading.Lock()
        self._tid = 1
        self._relay_tid = 40000

        self.connected = False
        self.state = "connecting"  # connecting | live | scanning | reconnecting
        self.last_sample_ts: int | None = None
        self.cloud_connected = False
        self.cloud_frames_relayed = 0
        self.cloud_last_ts: int | None = None
        self.last_error: str | None = None
        self.started_at = time.time()
        self.collector_info: dict[str, Any] = {
            "logger_ip": self.logger_ip,
            "local_ip": self.local_ip,
            "pn": None,
            "firmware": None,
            "hardware": None,
            "protocol_descriptor": None,
            "cloud_endpoint": None,
            "baudrate": None,
        }
        self.inverter_info: dict[str, Any] = {
            "model_code": None,
            "layout_code": None,
            "serial": None,
            "model_label": self.inverter_label,
            "config": {},
        }
        self.latest_sample: dict[str, Any] | None = None
        self._merged_pv_block: bool | None = None
        self._poll_cycle: int = 0

    def _next_tid(self) -> int:
        with self._lock:
            tid = self._tid
            self._tid = (self._tid % 29999) + 1
            return tid

    def _next_relay_tid(self) -> int:
        with self._lock:
            tid = self._relay_tid
            self._relay_tid = 40000 + ((self._relay_tid - 40000 + 1) % 25000)
            return tid

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run_loop, name="eybond-collector", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=4.0)

    def _set_state(self, state: str, *, connected: bool, error: str | None = None) -> None:
        changed = False
        with self._lock:
            if self.state != state or self.connected != connected or self.last_error != error:
                self.state = state
                self.connected = connected
                self.last_error = error
                changed = True
        if changed and self.on_state_change:
            try:
                self.on_state_change(self.get_snapshot())
            except Exception:
                pass

    def get_snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "connected": self.connected,
                "state": self.state,
                "last_sample_ts": self.last_sample_ts,
                "cloud_relay": {
                    "enabled": self.cloud_relay,
                    "connected": self.cloud_connected,
                    "host": f"{self.cloud_host}:{self.cloud_port}",
                    "frames_relayed": self.cloud_frames_relayed,
                    "last_ts": self.cloud_last_ts,
                },
                "last_error": self.last_error,
                "uptime_s": int(time.time() - self.started_at),
                "poll_interval": self.poll_interval,
                "collector": dict(self.collector_info),
                "inverter": {
                    **self.inverter_info,
                    "config": dict(self.inverter_info.get("config") or {}),
                },
                "sample": dict(self.latest_sample) if self.latest_sample else None,
            }

    def _update_logger_ip(self, new_ip: str) -> None:
        if not new_ip or new_ip == self.logger_ip:
            return
        old_ip = self.logger_ip
        self.logger_ip = new_ip
        with self._lock:
            self.collector_info["logger_ip"] = new_ip
        log.info("Logger DHCP IP updated automatically: %s -> %s", old_ip, new_ip)
        if self.on_ip_change:
            try:
                self.on_ip_change(old_ip, new_ip)
            except Exception:
                pass

    def _send_udp_trigger(self, full_subnet_scan: bool = False) -> None:
        self.local_ip = detect_local_ip(self.logger_ip)
        with self._lock:
            self.collector_info["local_ip"] = self.local_ip
        udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        udp.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        udp.settimeout(0.6)
        try:
            try:
                udp.bind((self.local_ip, 0))
            except OSError:
                udp.bind(("", 0))
            msg = f"set>server={self.local_ip}:{self.callback_port};".encode("ascii")
            bcast = subnet_broadcast(self.local_ip)

            if full_subnet_scan and len(self.local_ip.split(".")) == 4:
                prefix = ".".join(self.local_ip.split(".")[:3])
                log.info("Logger unreachable at %s — scanning %s.1-254 for DHCP IP change...", self.logger_ip, prefix)
                self._set_state("scanning", connected=False, error=f"scanning_{prefix}.0/24")
                for host in range(1, 255):
                    ip = f"{prefix}.{host}"
                    if ip == self.local_ip:
                        continue
                    try:
                        udp.sendto(msg, (ip, 58899))
                    except OSError:
                        pass
                # Check for first responder
                udp.settimeout(1.2)
                try:
                    reply, addr = udp.recvfrom(1024)
                    self._update_logger_ip(addr[0])
                    log.info("Found logger via /24 scan at %s: %s", addr[0], reply.decode("ascii", errors="replace").strip())
                    return
                except socket.timeout:
                    return

            # Fast path: unicast last-known IP (if set) + subnet broadcast + global broadcast
            targets: list[tuple[str, int]] = []
            if self.logger_ip:
                targets.append((self.logger_ip, 58899))
            targets.extend([(bcast, 58899), ("255.255.255.255", 58899)])
            for attempt in range(3):
                for target in targets:
                    try:
                        udp.sendto(msg, target)
                    except OSError:
                        pass
                try:
                    reply, addr = udp.recvfrom(1024)
                    self._update_logger_ip(addr[0])
                    log.info("UDP callback ack from %s: %s", addr[0], reply.decode("ascii", errors="replace").strip())
                    return
                except socket.timeout:
                    if attempt < 2:
                        time.sleep(0.25)
            log.debug("No immediate UDP reply from %s (waiting for TCP callback)", self.logger_ip)
        finally:
            udp.close()

    def _recv_matching_frame(
        self,
        conn: socket.socket,
        rx_buf: bytearray,
        expected_tid: int,
        expected_fc: int,
        timeout: float = 3.0,
    ) -> bytes | None:
        """Read complete EyeBond frames from `rx_buf` until one matches (tid, fcode).

        Discards any stale/late replies from previous timed-out requests or
        unsolicited heartbeats so the TCP stream can NEVER slip out of phase.
        """
        deadline = time.monotonic() + timeout
        while True:
            # First try to extract any already-buffered complete frame(s)
            while len(rx_buf) >= 8:
                hdr = decode_header(bytes(rx_buf[:8]))
                if not hdr or hdr["total_len"] < 8 or hdr["total_len"] > 1024:
                    # Resync: drop 1 byte if framing ever corrupted
                    del rx_buf[:1]
                    continue
                if len(rx_buf) < hdr["total_len"]:
                    break
                frame = bytes(rx_buf[: hdr["total_len"]])
                del rx_buf[: hdr["total_len"]]
                if hdr["tid"] == expected_tid and hdr["fcode"] == expected_fc:
                    return frame
                log.debug(
                    "Discarded out-of-order frame tid=%d fc=%d (wanted tid=%d fc=%d)",
                    hdr["tid"], hdr["fcode"], expected_tid, expected_fc,
                )

            rem = deadline - time.monotonic()
            if rem <= 0:
                return None
            conn.settimeout(min(rem, 0.5))
            try:
                chunk = conn.recv(4096)
            except socket.timeout:
                continue
            if not chunk:
                raise ConnectionError("logger_closed_socket")
            rx_buf.extend(chunk)

    def _query_fc2(self, conn: socket.socket, rx_buf: bytearray, param: int, devcode: int, devaddr: int) -> str | None:
        tid = self._next_tid()
        req = encode_header(tid, devcode, 9, devaddr, FC_QUERY_COLLECTOR) + bytes([param])
        conn.sendall(req)
        resp = self._recv_matching_frame(conn, rx_buf, tid, FC_QUERY_COLLECTOR, timeout=2.5)
        if not resp or len(resp) < 10:
            return None
        payload = resp[8:]
        if len(payload) < 2 or payload[0] != 0:
            return None
        return payload[2:].rstrip(b"\x00").decode("ascii", errors="replace").strip()

    def _read_modbus_block(
        self, conn: socket.socket, rx_buf: bytearray, start: int, count: int
    ) -> tuple[dict[int, int] | None, float]:
        tid = self._next_tid()
        req = build_modbus_fc03(1, start, count)
        frame = encode_header(tid, 1, 8 + len(req), 255, FC_FORWARD_TO_DEVICE) + req
        t0 = time.monotonic()
        conn.sendall(frame)
        resp = self._recv_matching_frame(conn, rx_buf, tid, FC_FORWARD_TO_DEVICE, timeout=3.0)
        dt_ms = (time.monotonic() - t0) * 1000.0
        if not resp or len(resp) < 13:
            return None, dt_ms
        inner = resp[8:]
        if len(inner) < 5:
            return None, dt_ms
        if crc16_modbus(inner[:-2]) != struct.unpack("<H", inner[-2:])[0]:
            log.debug("CRC mismatch on block %d..%d", start, start + count - 1)
            return None, dt_ms
        if inner[1] != 3:
            return None, dt_ms
        bc = inner[2]
        if bc != count * 2 or len(inner) < 3 + bc + 2:
            log.debug("Byte count mismatch on block %d: got %d expected %d", start, bc, count * 2)
            return None, dt_ms
        data = inner[3 : 3 + bc]
        regs = {start + i: struct.unpack(">H", data[2 * i : 2 * i + 2])[0] for i in range(count)}
        return regs, dt_ms

    def _read_static_metadata(self, conn: socket.socket, rx_buf: bytearray, devcode: int, devaddr: int) -> None:
        meta_map = [
            (2, "pn"),
            (5, "firmware"),
            (6, "hardware"),
            (14, "protocol_descriptor"),
            (21, "cloud_endpoint"),
            (34, "baudrate"),
        ]
        updates: dict[str, Any] = {}
        for p, k in meta_map:
            val = self._query_fc2(conn, rx_buf, p, devcode, devaddr)
            if val:
                updates[k] = val
            time.sleep(0.05)

        # Read inverter identity (171, 184, 186..197)
        inv_updates: dict[str, Any] = {}
        raw_id_regs: dict[str, int] = {}
        r_id, _ = self._read_modbus_block(conn, rx_buf, 171, 27)  # 171..197
        if r_id:
            inv_updates["model_code"] = r_id.get(171)
            inv_updates["layout_code"] = r_id.get(184)
            raw_ser = b"".join(struct.pack(">H", r_id.get(186 + i, 0)) for i in range(12))
            ser = raw_ser.rstrip(b"\x00").decode("ascii", errors="ignore").strip()
            if ser:
                inv_updates["serial"] = ser
            raw_id_regs = {str(k): v for k, v in sorted(r_id.items())}

        # Read read-only inverter configuration (600..655)
        cfg: dict[str, Any] = {}
        raw_cfg: dict[str, int] = {}
        r_cfg, _ = self._read_modbus_block(conn, rx_buf, 600, 56)
        if r_cfg:
            raw_cfg = {str(k): v for k, v in sorted(r_cfg.items())}
            cfg = {
                "output_priority": OUTPUT_PRIORITIES.get(r_cfg.get(601, -1), f"Mode {r_cfg.get(601)}"),
                "charge_priority": CHARGE_PRIORITIES.get(r_cfg.get(632, -1), f"Mode {r_cfg.get(632)}"),
                "battery_type": BATTERY_TYPES.get(r_cfg.get(630, -1), f"Type {r_cfg.get(630)}"),
                "rating_voltage_v": round(r_cfg.get(606, 0) / 10.0, 1),
                "rating_freq_hz": round(r_cfg.get(607, 0) / 100.0, 2),
                "bulk_voltage_v": round(r_cfg.get(637, 0) / 10.0, 1),
                "float_voltage_v": round(r_cfg.get(638, 0) / 10.0, 1),
                "max_charge_a": round(r_cfg.get(640, 0) / 10.0, 1),
                "max_ac_charge_a": round(r_cfg.get(641, 0) / 10.0, 1),
                "max_charge_soc": r_cfg.get(642),
                "redischarge_v": round(r_cfg.get(643, 0) / 10.0, 1),
                "under_voltage_v": round(r_cfg.get(644, 0) / 10.0, 1),
                "cutoff_voltage_v": round(r_cfg.get(646, 0) / 10.0, 1),
                "back_to_grid_soc": r_cfg.get(647),
                "cutoff_soc": r_cfg.get(650),
                "return_soc": r_cfg.get(648),
            }

        with self._lock:
            self.collector_info.update(updates)
            self.inverter_info.update(inv_updates)
            if cfg:
                self.inverter_info["config"] = cfg
            # Persist raw register dump to disk only (keep live SSE snapshots lean)
            disk_inverter = dict(self.inverter_info)
            if raw_id_regs:
                disk_inverter["raw_id_regs"] = raw_id_regs
            if raw_cfg:
                disk_inverter["raw_config_regs"] = raw_cfg
            snapshot_payload = {
                "captured_at": datetime.now(timezone.utc).isoformat(),
                "collector": dict(self.collector_info),
                "inverter": disk_inverter,
            }

        try:
            snap_path = Path(__file__).resolve().parent / "data" / "inverter_config.json"
            snap_path.parent.mkdir(parents=True, exist_ok=True)
            snap_path.write_text(json.dumps(snapshot_payload, indent=2) + "\n", encoding="utf-8")
        except Exception as e:
            log.debug("Could not persist inverter_config.json: %s", e)

    def _probe_merged_pv_block(self, conn: socket.socket, rx_buf: bytearray) -> bool:
        """One-time read-only FC03 check to see if registers 338..391 can be read in one block.

        Merging (338..353) + (389..391) into a single 54-register read eliminates one full
        RS-485 round-trip (~350ms) per poll. Automatically falls back to split reads if rejected.
        """
        with self._bus_lock:
            regs, ms = self._read_modbus_block(conn, rx_buf, 338, 54)
        if regs and all(r in regs for r in (338, 346, 348, 353, 389, 391)):
            log.info("Fast Modbus enabled: merged block 338..391 (54 regs) succeeded in %.0fms", ms)
            return True
        log.info("Merged block 338..391 unsupported; using standard split PV blocks (338..353 + 389..391)")
        return False

    def _poll_once(self, conn: socket.socket, rx_buf: bytearray, read_slow: bool) -> dict[str, Any] | None:
        all_regs: dict[int, int] = {}
        total_ms = 0.0
        prev = self.latest_sample or {}
        cycle = self._poll_cycle
        self._poll_cycle += 1

        # Tiered fast polling keeps RS-485 bus load low while delivering ~1s live power updates:
        # - Block 252..305 (battery V/I/W/SOC, total PV, load, temps) -> every tick
        # - Block 338..391 merged (or 338..353 + 389..391 split)       -> every tick
        # - Block 198..231 (mode, grid_a, grid_hz, t_inv)            -> every 4th tick (or first tick)
        # - Block 696..703 (day_kwh)                                 -> every 30s
        read_mode_block = (cycle == 0) or (cycle % 4 == 0) or not prev
        pv_idle = (
            bool(prev)
            and (prev.get("pv_w") or 0) == 0
            and (prev.get("pv1_w") or 0) == 0
            and (prev.get("pv2_w") or 0) == 0
        )

        core_blocks: list[tuple[int, int]] = [(252, 54)]
        if self._merged_pv_block:
            core_blocks.append((338, 54))
        else:
            core_blocks.append((338, 16))
            if not pv_idle or read_mode_block:
                core_blocks.append((389, 3))

        if read_mode_block:
            core_blocks.append((198, 34))

        required_core = len(core_blocks)
        blocks = list(core_blocks)
        if read_slow:
            blocks.append((696, 8))  # 696..703: clock + pv_generation_day/sum

        ok_core = 0
        for idx, (start, cnt) in enumerate(blocks):
            with self._bus_lock:
                regs, ms = self._read_modbus_block(conn, rx_buf, start, cnt)
            total_ms += ms
            if regs:
                all_regs.update(regs)
                if idx < required_core:
                    ok_core += 1
            elif start == 338 and cnt == 54 and self._merged_pv_block:
                # Self-heal: if merged block ever stops responding, drop back to split reads
                log.info("Merged block 338..391 missed; falling back to split PV blocks")
                self._merged_pv_block = False
                return None
            if idx + 1 < len(blocks):
                time.sleep(0.015)

        # Require all scheduled core telemetry blocks to succeed so partial reads never zero out live fields
        if ok_core < required_core:
            return None

        # If grid voltage just crossed the 80V outage threshold on a fast tick, fetch mode/grid_hz right away
        if not read_mode_block and prev:
            prev_grid_up = (prev.get("grid_v") or 0) >= 80
            cur_grid_up = (s16(all_regs[338]) / 10.0) >= 80 if 338 in all_regs else prev_grid_up
            if prev_grid_up != cur_grid_up:
                time.sleep(0.015)
                with self._bus_lock:
                    regs, ms = self._read_modbus_block(conn, rx_buf, 198, 34)
                total_ms += ms
                if regs:
                    all_regs.update(regs)

        def g(r: int, signed: bool = False, div: float = 1.0, default: Any = None) -> Any:
            if r not in all_regs:
                return default
            v = s16(all_regs[r]) if signed else all_regs[r]
            return round(v / div, 2) if div != 1.0 else v

        mode = g(201, default=prev.get("mode", 3))
        pv1_w = g(353, True, default=0)
        pv2_w = g(391, True, default=prev.get("pv2_w", 0) if pv_idle else 0)
        pv_w = g(302, True, default=pv1_w + pv2_w)
        if pv_w == 0 and (pv1_w or pv2_w):
            pv_w = pv1_w + pv2_w

        load_w = g(348, True, default=g(254, True, default=0))
        load_va = g(349, True, default=g(255, True, default=0))
        load_pct = g(350, True, default=g(256, True, default=0))
        grid_w = g(340, True, default=g(204, True, default=0))
        bat_v = g(277, True, 10.0, default=prev.get("bat_v", 0.0))
        bat_a = g(278, True, 10.0, default=0.0)
        bat_w = g(279, True, default=round(bat_v * bat_a))
        bat_soc = g(280, False, default=prev.get("bat_soc", 0))

        # Estimate battery runtime / time to full (assuming configured kWh pack, 15% reserve floor)
        est_label = "Idle"
        if bat_w < -30 and bat_soc is not None:
            usable_wh = max(0.0, ((bat_soc - 15) / 100.0) * self.battery_kwh * 1000.0)
            hrs = usable_wh / abs(bat_w)
            h_int, m_int = int(hrs), int((hrs - int(hrs)) * 60)
            est_label = f"~{h_int}h {m_int:02d}m left" if hrs < 99 else ">99h left"
        elif bat_w > 30 and bat_soc is not None:
            rem_wh = max(0.0, ((100 - bat_soc) / 100.0) * self.battery_kwh * 1000.0)
            hrs = rem_wh / bat_w
            h_int, m_int = int(hrs), int((hrs - int(hrs)) * 60)
            est_label = f"Full in {h_int}h {m_int:02d}m" if h_int > 0 else f"Full in {m_int}m"

        day_kwh = g(702, False, 100.0, default=prev.get("day_kwh", 0.0))
        fault = g(100, False, default=prev.get("fault", 0))
        warning = g(104, False, default=prev.get("warning", 0))
        now_wall = time.time()

        return {
            "ts": int(now_wall),
            "ts_ms": int(now_wall * 1000),
            "mode": mode,
            "mode_label": OPERATING_MODES.get(mode, f"Mode {mode}"),
            "pv_w": pv_w,
            "pv1_w": pv1_w,
            "pv1_v": g(351, True, 10.0, default=0.0),
            "pv1_a": g(352, True, 10.0, default=0.0),
            "pv2_w": pv2_w,
            "pv2_v": g(389, True, 10.0, default=prev.get("pv2_v", 0.0) if pv_idle else 0.0),
            "pv2_a": g(390, True, 10.0, default=prev.get("pv2_a", 0.0) if pv_idle else 0.0),
            "pv_chg_w": g(303, True, default=0),
            "pv_chg_a": g(304, True, 10.0, default=0.0),
            "bat_w": bat_w,
            "bat_v": bat_v,
            "bat_a": bat_a,
            "bat_soc": bat_soc,
            "bat_est": est_label,
            "load_w": load_w,
            "load_va": load_va,
            "load_pct": load_pct,
            "out_v": g(346, True, 10.0, default=0.0),
            "out_a": g(347, True, 10.0, default=g(252, True, 10.0, default=0.0)),
            "out_hz": g(253, True, 100.0, default=0.0),
            "grid_w": grid_w,
            "grid_v": g(338, True, 10.0, default=0.0),
            "grid_a": g(202, True, 10.0, default=prev.get("grid_a", 0.0)),
            "grid_hz": g(203, True, 100.0, default=prev.get("grid_hz", 0.0)),
            "inv_w": g(344, True, default=g(228, True, default=0)),
            "t_inv": g(231, True, default=prev.get("t_inv", 0)),
            "t_dc": g(281, True, default=prev.get("t_dc", 0)),
            "t_pv": g(305, True, default=prev.get("t_pv", 0)),
            "day_kwh": day_kwh,
            "fault": fault,
            "warning": warning,
            "rtt_ms": int(round(total_ms)),
        }

    def _cloud_relay_loop(self, conn: socket.socket, rx_buf: bytearray, session_stop: threading.Event) -> None:
        """Multiplex SmartESS cloud (ess.eybond.com:502) onto the live logger connection.

        Acquires `_bus_lock` per frame so local 2-second polls and cloud heartbeats/reads
        never collide on the logger's RS485 bus, and remaps TIDs into 40000..64999.
        Strictly read-only: relays FC=1 (heartbeat), FC=2 (collector query), and FC=4
        Modbus reads (FC03/FC04); ignores collector config writes (FC=3) and Modbus writes.
        """
        while not self._stop.is_set() and not session_stop.is_set():
            cloud_sock: socket.socket | None = None
            try:
                cloud_sock = socket.create_connection((self.cloud_host, self.cloud_port), timeout=8.0)
                cloud_sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                with self._lock:
                    self.cloud_connected = True
                log.info("SmartESS cloud relay connected to %s:%d", self.cloud_host, self.cloud_port)

                cbuf = bytearray()
                while not self._stop.is_set() and not session_stop.is_set():
                    cloud_sock.settimeout(1.0)
                    try:
                        chunk = cloud_sock.recv(4096)
                    except socket.timeout:
                        continue
                    if not chunk:
                        raise ConnectionError("cloud_closed")
                    cbuf.extend(chunk)

                    while len(cbuf) >= 8:
                        hdr = decode_header(bytes(cbuf[:8]))
                        if not hdr or hdr["total_len"] < 8 or hdr["total_len"] > 1024:
                            del cbuf[:1]
                            continue
                        if len(cbuf) < hdr["total_len"]:
                            break
                        cframe = bytes(cbuf[: hdr["total_len"]])
                        del cbuf[: hdr["total_len"]]

                        fc = hdr["fcode"]
                        orig_tid = hdr["tid"]
                        # Strictly read-only relay guard (FC=1 heartbeat, FC=2 query, FC=4 Modbus read, FC=17 realtime trigger)
                        if fc not in (FC_HEARTBEAT, FC_QUERY_COLLECTOR, FC_FORWARD_TO_DEVICE, 17):
                            log.info("Cloud relay skipped write/unsupported fc=%d len=%d", fc, len(cframe))
                            continue
                        if fc == FC_FORWARD_TO_DEVICE and len(cframe) >= 10:
                            modbus_fc = cframe[9]
                            if modbus_fc not in (3, 4):
                                log.info("Cloud relay skipped non-read Modbus fc=0x%02x", modbus_fc)
                                continue

                        relay_tid = self._next_relay_tid()
                        fwd = struct.pack(">H", relay_tid) + cframe[2:]
                        with self._bus_lock:
                            if session_stop.is_set():
                                break
                            conn.sendall(fwd)
                            reply = self._recv_matching_frame(conn, rx_buf, relay_tid, fc, timeout=3.5)

                        if reply and len(reply) >= 8:
                            restored = struct.pack(">H", orig_tid) + reply[2:]
                            cloud_sock.sendall(restored)
                            with self._lock:
                                self.cloud_frames_relayed += 1
                                self.cloud_last_ts = int(time.time())
                            log.debug("Relayed cloud fc=%d orig_tid=%d (%dB -> %dB)", fc, orig_tid, len(cframe), len(reply))
                        else:
                            log.info("Cloud relay timeout waiting for logger reply to fc=%d", fc)

            except Exception as e:
                log.info("SmartESS cloud relay disconnected (%s), retrying in 8s", e)
            finally:
                with self._lock:
                    self.cloud_connected = False
                if cloud_sock:
                    try:
                        cloud_sock.close()
                    except OSError:
                        pass
            if not session_stop.is_set() and not self._stop.is_set():
                session_stop.wait(8.0)

    def _run_loop(self) -> None:
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("0.0.0.0", self.callback_port))
        srv.listen(4)
        srv.settimeout(1.5)
        log.info("Listening for EyeBond callback on 0.0.0.0:%d (logger %s)", self.callback_port, self.logger_ip or "auto-discover")

        backoff = 1.0
        missed_connects = 0
        try:
            while not self._stop.is_set():
                do_scan = missed_connects >= 2 or (not self.logger_ip and missed_connects >= 1)
                if not do_scan:
                    self._set_state("reconnecting" if self.last_sample_ts else "connecting", connected=False, error=self.last_error)
                try:
                    self._send_udp_trigger(full_subnet_scan=do_scan)
                except OSError as e:
                    self._set_state("reconnecting", connected=False, error=f"udp_error: {e}")
                    self._stop.wait(min(10.0, backoff))
                    backoff = min(10.0, backoff * 1.5)
                    missed_connects += 1
                    continue

                # Wait up to 8s for logger callback
                conn = None
                peer = None
                wait_until = time.monotonic() + 8.0
                while not self._stop.is_set() and time.monotonic() < wait_until:
                    try:
                        conn, peer = srv.accept()
                        log.info("Logger connected from %s:%d", peer[0], peer[1])
                        break
                    except socket.timeout:
                        continue

                if conn is None:
                    missed_connects += 1
                    self._set_state("scanning" if missed_connects >= 2 else "reconnecting", connected=False, error="logger_unreachable")
                    self._stop.wait(min(8.0, backoff))
                    backoff = min(8.0, backoff * 1.4)
                    continue

                backoff = 1.0
                missed_connects = 0
                if peer and peer[0]:
                    self._update_logger_ip(peer[0])
                rx_buf = bytearray()
                session_stop = threading.Event()
                relay_thread: threading.Thread | None = None
                try:
                    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    # Handshake FC=1
                    hb_tid = self._next_tid()
                    conn.sendall(build_heartbeat(hb_tid, 60))
                    hb = self._recv_matching_frame(conn, rx_buf, hb_tid, FC_HEARTBEAT, timeout=3.0)
                    hdr = decode_header(hb) if hb else None
                    devcode = hdr["devcode"] if hdr and hdr["devcode"] else 258
                    devaddr = hdr["devaddr"] if hdr and hdr["devaddr"] else 255
                    if hb and len(hb) >= 22:
                        pn = hb[8:22].rstrip(b"\x00").decode("ascii", errors="ignore").strip()
                        if pn:
                            if self.expected_pn and pn != self.expected_pn:
                                log.warning("Ignoring unexpected collector PN %s (expected %s)", pn, self.expected_pn)
                                raise ConnectionError("unexpected_collector_pn")
                            with self._lock:
                                self.collector_info["pn"] = pn

                    self._set_state("live", connected=True, error=None)

                    self._read_static_metadata(conn, rx_buf, devcode, devaddr)
                    self._poll_cycle = 0
                    self._merged_pv_block = self._probe_merged_pv_block(conn, rx_buf)

                    # Start SmartESS cloud multiplexer so the SmartESS app stays live too!
                    if self.cloud_relay:
                        relay_thread = threading.Thread(
                            target=self._cloud_relay_loop,
                            args=(conn, rx_buf, session_stop),
                            name="smartess-relay",
                            daemon=True,
                        )
                        relay_thread.start()

                    last_hb = time.monotonic()
                    last_slow = 0.0
                    consec_fail = 0

                    while not self._stop.is_set():
                        cycle_start = time.monotonic()
                        now = cycle_start

                        if now - last_hb > 45.0:
                            hb_tid = self._next_tid()
                            with self._bus_lock:
                                conn.sendall(build_heartbeat(hb_tid, 60))
                                self._recv_matching_frame(conn, rx_buf, hb_tid, FC_HEARTBEAT, timeout=2.5)
                            last_hb = now

                        read_slow = (now - last_slow) >= 30.0
                        sample = self._poll_once(conn, rx_buf, read_slow=read_slow)
                        if sample:
                            consec_fail = 0
                            if read_slow:
                                last_slow = now
                            with self._lock:
                                self.latest_sample = sample
                                self.last_sample_ts = sample["ts"]
                            self._set_state("live", connected=True, error=None)
                            if self.on_sample:
                                try:
                                    self.on_sample(sample)
                                except Exception:
                                    log.exception("on_sample callback error")
                        else:
                            consec_fail += 1
                            if consec_fail >= 3:
                                raise ConnectionError("too_many_missed_polls")

                        elapsed = time.monotonic() - cycle_start
                        # Always leave >=200ms idle breathing room so the EyeBond dongle MCU is never saturated
                        sleep_for = max(0.20, self.poll_interval - elapsed)
                        self._stop.wait(sleep_for)

                except Exception as e:
                    log.warning("Logger session ended (%s), reconnecting...", e)
                    self._set_state("reconnecting", connected=False, error=str(e))
                finally:
                    session_stop.set()
                    if relay_thread and relay_thread.is_alive():
                        relay_thread.join(timeout=2.0)
                    try:
                        conn.close()
                    except OSError:
                        pass
        finally:
            try:
                srv.close()
            except OSError:
                pass
            with self._lock:
                self.connected = False
