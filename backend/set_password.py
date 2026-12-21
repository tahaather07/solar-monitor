#!/usr/bin/env python3
"""Set or update the Solar Monitor dashboard password (stored as salted PBKDF2-SHA256 in config.json)."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import secrets
import sys
from pathlib import Path

from auth import hash_password

CFG_PATH = Path(__file__).resolve().parent / "config.json"
MIN_PASSWORD_LEN = 8


def _load_cfg() -> dict:
    if CFG_PATH.is_file():
        return json.loads(CFG_PATH.read_text(encoding="utf-8-sig"))
    return {}


def _save_cfg(cfg: dict) -> None:
    CFG_PATH.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
    if os.name != "nt":
        try:
            os.chmod(CFG_PATH, 0o600)
        except OSError:
            pass


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Set, update, or disable the Solar Monitor dashboard login password."
    )
    parser.add_argument(
        "--username",
        default=None,
        help="Dashboard login username to store in config.json (default: keeps existing or 'admin').",
    )
    parser.add_argument(
        "--password-stdin",
        action="store_true",
        help="Read the new password from stdin (first line) instead of prompting interactively.",
    )
    parser.add_argument(
        "--disable",
        action="store_true",
        help="Disable authentication by clearing password_hash and api_token in config.json.",
    )
    args = parser.parse_args()

    if args.disable:
        if CFG_PATH.is_file():
            cfg = _load_cfg()
            cfg["password_hash"] = ""
            cfg["api_token"] = ""
            _save_cfg(cfg)
            print("Authentication disabled in config.json. Restart server.py to apply.")
        else:
            print("No config.json found; authentication is already disabled.")
        return

    if args.password_stdin:
        pwd = sys.stdin.readline().rstrip("\r\n")
    else:
        pwd = getpass.getpass("Enter new Solar Monitor password: ")

    if len(pwd) < MIN_PASSWORD_LEN:
        print(f"Password must be at least {MIN_PASSWORD_LEN} characters.", file=sys.stderr)
        sys.exit(1)

    if not args.password_stdin:
        confirm = getpass.getpass("Confirm password: ")
        if pwd != confirm:
            print("Passwords do not match.", file=sys.stderr)
            sys.exit(1)

    cfg = _load_cfg()
    if args.username is not None:
        clean_user = args.username.strip().lower()
        if not clean_user:
            print("Username cannot be empty.", file=sys.stderr)
            sys.exit(1)
        cfg["auth_username"] = clean_user
    else:
        cfg.setdefault("auth_username", "admin")

    cfg["password_hash"] = hash_password(pwd)
    if not cfg.get("session_secret"):
        cfg["session_secret"] = secrets.token_hex(32)
    cfg.setdefault("lan_bypass_auth", False)
    _save_cfg(cfg)
    print(f"Saved salted PBKDF2 password hash for '{cfg['auth_username']}' to {CFG_PATH}.")
    print("Restart server.py to activate login protection.")


if __name__ == "__main__":
    main()
