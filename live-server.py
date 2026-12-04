#!/usr/bin/env python3
"""Petit serveur local avec live reload (SSE) pour NeoVie."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import queue
import threading
import time
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
WATCH_GLOBS = ("*.html", "*.js", "*.css")
POLL_INTERVAL = 0.4


class ReloadHub:
    def __init__(self) -> None:
        self._subs: list[queue.Queue[str]] = []
        self._lock = threading.Lock()
        self._token = 0

    def subscribe(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=8)
        with self._lock:
            self._subs.append(q)
            token = self._token
        q.put(json.dumps({"type": "hello", "token": token}))
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._lock:
            if q in self._subs:
                self._subs.remove(q)

    def bump(self, reason: str) -> None:
        with self._lock:
            self._token += 1
            token = self._token
            subs = list(self._subs)
        # Signal "update" : la page affiche une notif, sans refresh forcé
        payload = json.dumps({"type": "update", "token": token, "reason": reason})
        for q in subs:
            try:
                q.put_nowait(payload)
            except queue.Full:
                pass


HUB = ReloadHub()


def snapshot() -> dict[str, float]:
    out: dict[str, float] = {}
    for pattern in WATCH_GLOBS:
        for path in ROOT.glob(pattern):
            if path.is_file():
                try:
                    out[str(path.relative_to(ROOT))] = path.stat().st_mtime_ns
                except OSError:
                    pass
    return out


def watch_loop(stop: threading.Event) -> None:
    prev = snapshot()
    while not stop.wait(POLL_INTERVAL):
        cur = snapshot()
        if cur != prev:
            changed = sorted(set(cur) | set(prev))
            names = [n for n in changed if cur.get(n) != prev.get(n)]
            reason = ", ".join(names[:5]) or "files"
            print(f"[live-reload] changement détecté : {reason}", flush=True)
            HUB.bump(reason)
            prev = cur


class LiveHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        if self.path.startswith("/__livereload"):
            return
        super().log_message(fmt, *args)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/__livereload":
            self._sse()
            return
        if parsed.path == "/__livereload/ping":
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            body = json.dumps({"ok": True, "root": str(ROOT)}).encode()
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def end_headers(self) -> None:
        # Aide le client de polling même hors SSE
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def _sse(self) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        q = HUB.subscribe()
        try:
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                try:
                    msg = q.get(timeout=15)
                    self.wfile.write(f"data: {msg}\n\n".encode())
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            HUB.unsubscribe(q)

    def translate_path(self, path: str) -> str:
        # Empêche de sortir du dossier du jeu
        path = unquote(urlparse(path).path)
        path = path.lstrip("/")
        full = (ROOT / path).resolve()
        if ROOT not in full.parents and full != ROOT:
            return str(ROOT / "missing")
        if full.is_dir():
            index = full / "index.html"
            if index.exists():
                return str(index)
        return str(full)


def main() -> None:
    parser = argparse.ArgumentParser(description="Serveur NeoVie + live reload")
    parser.add_argument(
        "--host",
        default="0.0.0.0",
        help="Adresse d’écoute (0.0.0.0 = accessible sur le Wi‑Fi local)",
    )
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    stop = threading.Event()
    watcher = threading.Thread(target=watch_loop, args=(stop,), daemon=True)
    watcher.start()

    mimetypes.add_type("text/javascript", ".js")
    httpd = ThreadingHTTPServer((args.host, args.port), LiveHandler)
    print(f"[live-reload] NeoVie sur http://{args.host}:{args.port}/index.html", flush=True)
    print(
        "[live-reload] écoute LAN — ouvrir http://<IP-Wi‑Fi>:%s/ depuis le téléphone" % args.port,
        flush=True,
    )
    print("[live-reload] surveillance .html/.js/.css — signal 'update' (pas de refresh forcé)", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[live-reload] arrêt", flush=True)
    finally:
        stop.set()
        httpd.server_close()


if __name__ == "__main__":
    os.chdir(ROOT)
    main()
