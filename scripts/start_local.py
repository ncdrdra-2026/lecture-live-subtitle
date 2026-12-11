#!/usr/bin/env python3
"""
一鍵啟動 Lecture Live Subtitle 本機 HTTP 伺服器（零外部依賴）
使用 localhost 確保瀏覽器允許麥克風存取與 AudioWorklet 運作。
"""

import argparse
import functools
import http.server
import mimetypes
import socket
import sys
import webbrowser
from pathlib import Path

# 確保 Windows 系統下 .js / .mjs 正確回傳 application/javascript
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")

SKILL_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = SKILL_ROOT / "web"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        # 避免本機開發修改後被瀏覽器快取
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def find_free_port(start_port: int, max_tries: int = 20) -> int:
    for port in range(start_port, start_port + max_tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"找不到可用連接埠（已嘗試 {start_port}..{start_port + max_tries - 1}）")


def main() -> int:
    parser = argparse.ArgumentParser(description="啟動 Lecture Live Subtitle 本機伺服器")
    parser.add_argument("--port", type=int, default=8765, help="起始連接埠（預設 8765）")
    parser.add_argument("--no-open", action="store_true", help="啟動後不自動開啟瀏覽器")
    parser.add_argument("--check", action="store_true", help="僅檢查 web/ 檔案結構並退出")
    args = parser.parse_args()

    index_file = WEB_DIR / "index.html"
    if not index_file.is_file():
        print(f"[ERROR] 找不到前端入口檔案：{index_file}", file=sys.stderr)
        return 1

    if args.check:
        print(f"[OK] Web 目錄檢查通過：{WEB_DIR}")
        return 0

    port = find_free_port(args.port)
    url = f"http://localhost:{port}/"
    handler = functools.partial(QuietHandler, directory=str(WEB_DIR))

    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"Lecture Live Subtitle 已啟動：{url}")
        print(f"靜態檔案目錄：{WEB_DIR}")
        print("按 Ctrl+C 停止伺服器。")
        if not args.no_open:
            webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n伺服器已停止。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
