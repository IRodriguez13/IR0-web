#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Serve web/ on this machine.

With the two headers a page needs to share memory between its workers, and
with byte ranges, which let the disk image be read piece by piece.

The server listens on 127.0.0.1 only, does not list directories, and does
not serve files outside web/.

--share is a host folder the page can mount at /mnt/host over 9P. Paths
stay inside that folder. A read or a write is at most 1 MiB, and a file
the guest grows is at most 64 MiB.
"""
import argparse
import http.server
import json
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

WEB = Path(__file__).resolve().parent.parent / "web"
RANGE = re.compile(r"bytes=(\d+)-(\d*)$")
WHOLE = re.compile(r"\d+$")
SHARE = None
MAX_IO = 1 << 20
MAX_FILE = 64 << 20
MAX_NAMES = 4096
LOOPBACK = {"127.0.0.1", "::1"}


def share_path(rel):
    if SHARE is None:
        return None
    rel = unquote(rel or "").lstrip("/")
    if "\0" in rel or ".." in Path(rel).parts:
        return None
    target = (SHARE / rel).resolve()
    try:
        target.relative_to(SHARE.resolve())
    except ValueError:
        return None
    return target


def whole(text, most):
    if text is None or not WHOLE.fullmatch(text):
        return None
    value = int(text)
    if value > most:
        return None
    return value


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".wasm": "application/wasm"}

    def parse_request(self):
        if not super().parse_request():
            return False
        if self.client_address[0] not in LOOPBACK:
            self.send_error(403)
            return False
        return True

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def translate_path(self, path):
        rel = unquote(urlparse(path).path)
        if "\0" in rel:
            return str(WEB / ".missing")
        target = (WEB / rel.lstrip("/")).resolve()
        try:
            target.relative_to(WEB.resolve())
        except ValueError:
            return str(WEB / ".missing")
        if target.is_dir():
            index = target / "index.html"
            if index.is_file():
                return str(index)
            return str(WEB / ".missing")
        return str(target)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/sharefs":
            return self.sharefs(parsed, write=False)
        asked = RANGE.match(self.headers.get("Range", ""))
        path = Path(self.translate_path(self.path))
        if not asked or not path.is_file():
            return super().do_GET()
        size = path.stat().st_size
        first = int(asked[1])
        last = min(int(asked[2] or size - 1), size - 1)
        if first > last:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(str(path)))
        self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
        self.send_header("Content-Length", str(last - first + 1))
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(first)
            left = last - first + 1
            while left and (part := f.read(min(left, 1 << 20))):
                self.wfile.write(part)
                left -= len(part)

    def do_PUT(self):
        parsed = urlparse(self.path)
        if parsed.path == "/sharefs":
            return self.sharefs(parsed, write=True)
        self.send_error(404)

    def sharefs(self, parsed, write):
        q = {k: v[0] for k, v in parse_qs(parsed.query).items()}
        op = q.get("op", "")
        path = share_path(q.get("path", ""))
        if path is None:
            self.send_error(404)
            return
        try:
            if op == "stat":
                if not path.exists():
                    self.send_error(404)
                    return
                body = json.dumps({
                    "dir": path.is_dir(),
                    "lnk": path.is_symlink(),
                    "size": 0 if path.is_dir() else path.stat().st_size,
                }).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if op == "readdir":
                if not path.is_dir():
                    self.send_error(404)
                    return
                names = sorted(path.iterdir(), key=lambda p: p.name)
                if len(names) > MAX_NAMES:
                    self.send_error(413)
                    return
                ents = [{"name": p.name, "dir": p.is_dir()} for p in names]
                body = json.dumps(ents).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if op == "read":
                if not path.is_file():
                    self.send_error(404)
                    return
                off = whole(q.get("offset", "0"), MAX_FILE)
                count = whole(q.get("count", "0"), MAX_IO)
                if off is None or count is None:
                    self.send_error(400)
                    return
                with open(path, "rb") as f:
                    f.seek(off)
                    data = f.read(count)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            if op == "readlink":
                body = os.readlink(path).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if op == "write" and write:
                length = whole(self.headers.get("Content-Length"), MAX_IO)
                off = whole(q.get("offset", "0"), MAX_FILE)
                if length is None or off is None or off + length > MAX_FILE:
                    self.send_error(400)
                    return
                data = self.rfile.read(length) if length else b""
                if path.exists() and path.stat().st_size > MAX_FILE:
                    self.send_error(413)
                    return
                path.parent.mkdir(parents=True, exist_ok=True)
                with open(path, "r+b" if path.exists() else "wb") as f:
                    if path.exists() or off:
                        f.seek(off)
                    f.write(data)
                self.send_response(204)
                self.end_headers()
                return
            if op == "create":
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
                self.send_response(204)
                self.end_headers()
                return
            if op == "mkdir":
                path.mkdir(parents=True, exist_ok=True)
                self.send_response(204)
                self.end_headers()
                return
            if op == "unlink":
                if path.is_dir():
                    path.rmdir()
                elif path.exists():
                    path.unlink()
                self.send_response(204)
                self.end_headers()
                return
            if op == "rename":
                dest = share_path(q.get("to", ""))
                if dest is None:
                    self.send_error(404)
                    return
                path.rename(dest)
                self.send_response(204)
                self.end_headers()
                return
            if op == "truncate":
                size = whole(q.get("size", "0"), MAX_FILE)
                if size is None:
                    self.send_error(400)
                    return
                with open(path, "r+b") as f:
                    f.truncate(size)
                self.send_response(204)
                self.end_headers()
                return
            if op == "symlink":
                target = q.get("target", "")
                if not target or "\0" in target or len(target) > 4096:
                    self.send_error(400)
                    return
                os.symlink(target, path)
                self.send_response(204)
                self.end_headers()
                return
        except (OSError, ValueError):
            self.send_error(500)
            return
        self.send_error(400)


def main():
    global SHARE
    args = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    args.add_argument("--port", type=int, default=8080, help="0: any free one")
    args.add_argument("--share", type=Path, default=None,
                      help="host folder for Share a folder")
    parsed = args.parse_args()
    if parsed.share:
        parsed.share.mkdir(parents=True, exist_ok=True)
        SHARE = parsed.share.resolve()
    os.chdir(WEB)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", parsed.port), Handler)
    print(f"http://127.0.0.1:{server.server_port}/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
