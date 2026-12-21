"""Self-hosted authentication: salted PBKDF2-SHA256 passwords, HMAC-SHA256 session tokens, and IP rate limiting."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import secrets
import threading
import time
from typing import Any

PBKDF2_ITERATIONS = 200_000
TOKEN_TTL_SECONDS = 30 * 86400  # 30 days
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_SECONDS = 600  # 10 minutes
# Across ALL clients: backstop in case a proxy hides/pools the real client IP.
GLOBAL_MAX_FAILED_ATTEMPTS = 30
_GLOBAL_KEY = "*"


def hash_password(password: str) -> str:
    """Create a salted PBKDF2-SHA256 password hash string."""
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored PBKDF2-SHA256 hash."""
    try:
        alg, iters_s, salt_hex, dk_hex = stored_hash.split("$", 3)
        if alg != "pbkdf2_sha256":
            return False
        iters = int(iters_s)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def is_private_lan_ip(ip_str: str) -> bool:
    """True when `ip_str` is loopback or private RFC1918 LAN (NOT Tailscale 100.64/10 CGNAT)."""
    try:
        ip = ipaddress.ip_address(ip_str)
        if ip.is_loopback:
            return True
        if ip.version == 4:
            # Exclude 100.64.0.0/10 (Tailscale CGNAT) so Funnel/Tailscale still respects auth
            if ip in ipaddress.ip_network("100.64.0.0/10"):
                return False
            return ip.is_private
        return ip.is_private
    except ValueError:
        return False


def is_trusted_proxy(ip_str: str, trusted_proxies: list[str] | tuple[str, ...]) -> bool:
    """True when `ip_str` matches any exact IP or CIDR in `trusted_proxies`."""
    try:
        ip = ipaddress.ip_address(ip_str)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
    except ValueError:
        return False
    for entry in trusted_proxies:
        raw = (entry or "").strip()
        if not raw:
            continue
        try:
            if "/" in raw:
                if ip in ipaddress.ip_network(raw, strict=False):
                    return True
            else:
                target = ipaddress.ip_address(raw)
                if isinstance(target, ipaddress.IPv6Address) and target.ipv4_mapped:
                    target = target.ipv4_mapped
                if ip == target:
                    return True
        except ValueError:
            continue
    return False


class AuthManager:
    def __init__(
        self,
        *,
        username: str = "admin",
        password_hash: str = "",
        api_token: str = "",
        session_secret: str = "",
        lan_bypass: bool = False,
    ) -> None:
        self.username = (username or "admin").strip().lower()
        self.password_hash = (password_hash or "").strip()
        self.api_token = (api_token or "").strip()
        self.session_secret = (session_secret or "").strip() or secrets.token_hex(32)
        self.lan_bypass = bool(lan_bypass)
        self._lock = threading.Lock()
        self._failures: dict[str, list[float]] = {}

    def verify_credentials(self, username: str, password: str) -> bool:
        """Constant-time check for username + PBKDF2 password (or legacy API token)."""
        user_ok = hmac.compare_digest((username or "").strip().lower(), self.username)
        if self.password_hash and verify_password(password, self.password_hash):
            return user_ok
        if self.api_token and hmac.compare_digest(password, self.api_token):
            return True
        return False

    @property
    def enabled(self) -> bool:
        return bool(self.password_hash or self.api_token)

    @property
    def password_login_enabled(self) -> bool:
        return bool(self.password_hash)

    def _prune_failures(self, client_ip: str, now: float) -> list[float]:
        arr = [t for t in self._failures.get(client_ip, []) if now - t < LOCKOUT_SECONDS]
        self._failures[client_ip] = arr
        return arr

    def is_locked_out(self, client_ip: str) -> int:
        """Return remaining lockout seconds (0 if not locked out): per-client or global."""
        now = time.time()
        remaining = 0
        with self._lock:
            for key, limit in ((client_ip, MAX_FAILED_ATTEMPTS), (_GLOBAL_KEY, GLOBAL_MAX_FAILED_ATTEMPTS)):
                arr = self._prune_failures(key, now)
                if len(arr) >= limit:
                    remaining = max(remaining, max(1, int(LOCKOUT_SECONDS - (now - arr[0]))))
        return remaining

    def record_failure(self, client_ip: str) -> int:
        now = time.time()
        with self._lock:
            arr = self._prune_failures(client_ip, now)
            arr.append(now)
            garr = self._prune_failures(_GLOBAL_KEY, now)
            garr.append(now)
            return max(0, MAX_FAILED_ATTEMPTS - len(arr))

    def clear_failures(self, client_ip: str) -> None:
        with self._lock:
            self._failures.pop(client_ip, None)

    def issue_session_token(self, ttl_s: int = TOKEN_TTL_SECONDS) -> dict[str, Any]:
        exp = int(time.time()) + ttl_s
        payload = json.dumps({"exp": exp, "v": 1}, separators=(",", ":")).encode("utf-8")
        p_b64 = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
        sig = hmac.new(self.session_secret.encode("utf-8"), p_b64.encode("ascii"), hashlib.sha256).digest()
        s_b64 = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
        return {"token": f"{p_b64}.{s_b64}", "expires_at": exp}

    def verify_token(self, token: str) -> bool:
        if not token:
            return False
        if self.api_token and hmac.compare_digest(token, self.api_token):
            return True
        if "." not in token:
            return False
        try:
            p_b64, s_b64 = token.split(".", 1)
            expected = hmac.new(self.session_secret.encode("utf-8"), p_b64.encode("ascii"), hashlib.sha256).digest()
            exp_b64 = base64.urlsafe_b64encode(expected).decode("ascii").rstrip("=")
            if not hmac.compare_digest(s_b64, exp_b64):
                return False
            pad = "=" * ((4 - len(p_b64) % 4) % 4)
            payload = json.loads(base64.urlsafe_b64decode(p_b64 + pad).decode("utf-8"))
            return int(payload.get("exp", 0)) > int(time.time())
        except Exception:
            return False

    def authorize_request(
        self,
        client_ip: str,
        auth_header: str,
        query_token: str,
        forwarded_for: str = "",
        *,
        proxied: bool = False,
    ) -> bool:
        if not self.enabled:
            return True
        # Never allow LAN bypass when request came through Tailscale Funnel / any reverse proxy
        if self.lan_bypass and not proxied and not forwarded_for and is_private_lan_ip(client_ip):
            return True
        tok = ""
        if auth_header.startswith("Bearer "):
            tok = auth_header[7:].strip()
        elif query_token:
            tok = query_token.strip()
        return self.verify_token(tok)
