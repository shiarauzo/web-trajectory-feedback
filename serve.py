#!/usr/bin/env python3
"""Serve the 3D pointing study and receive Quest uploads.

Usage:
  python3 serve.py              # port 8000
  python3 serve.py 8000

Saves POSTs to ./data/ as CSV + JSON. Prints USB/ADB and HTTPS-tunnel instructions.
"""

from __future__ import annotations

import json
import socket
import sys
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000


def lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def safe_stem(pid: str, cond: str) -> str:
    def clean(value: str) -> str:
        return "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in value)[:40] or "x"

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return f"pointing_{clean(pid)}_{clean(cond)}_{stamp}"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.end_headers()

    def do_POST(self) -> None:
        if self.path.rstrip("/") != "/ingest":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self.send_error(400, "invalid JSON")
            return
        pid = str(payload.get("participant_id", "unknown"))
        cond = str(payload.get("condition", "na"))
        stem = DATA / safe_stem(pid, cond)
        json_path = stem.with_suffix(".json")
        csv_path = stem.with_suffix(".csv")
        json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        csv_text = payload.get("csv")
        if not csv_text:
            csv_text = ""
        csv_path.write_text(csv_text, encoding="utf-8")
        print(f"Saved {json_path.name} and {csv_path.name} ({len(payload.get('trials') or [])} trials)")
        body = json.dumps({"ok": True, "saved": csv_path.name}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main() -> None:
    ip = lan_ip()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Serving {ROOT}")
    print(f"  Local:  http://127.0.0.1:{PORT}")
    print(f"  LAN:    http://{ip}:{PORT}  (WebXR will NOT work on this URL; it is not HTTPS)")
    print(f"  Uploads go to {DATA}")
    print()
    print("Quest / WebXR (recommended, USB):")
    print("  1. Enable Developer Mode and USB debugging on the Quest")
    print("  2.  adb devices")
    print(f"  3.  adb reverse tcp:{PORT} tcp:{PORT}")
    print(f"  4.  In Quest Browser open  http://127.0.0.1:{PORT}")
    print("     localhost is a secure context, so immersive-vr works without a certificate.")
    print()
    print("If you have no USB cable, HTTPS tunnel from another terminal:")
    print(f"  npx --yes cloudflared tunnel --url http://127.0.0.1:{PORT}")
    print("  Then open the https://*.trycloudflare.com URL in Quest Browser.")
    print()
    print("Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
