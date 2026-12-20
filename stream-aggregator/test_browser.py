"""Optional integration check with Playwright and a local-only video fixture."""
import asyncio
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from playwright.async_api import BrowserType

sys.path.insert(0, str(Path(__file__).parent / "python-worker"))
import main


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type","text/html")
        self.end_headers()
        self.wfile.write(b"<title>test</title><script>fetch('/fixture.mp4')</script>")


async def check():
    main._ENABLE_JS_FALLBACK = True
    server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"
    launches = []
    launch = BrowserType.launch

    async def counted(self, **kwargs):
        launches.append(self)
        return await launch(self, channel=os.environ.get("BROWSER_CHANNEL"), **kwargs)

    try:
        async with main.lifespan(main.app):
            with patch.object(BrowserType, "launch", counted):
                results = await asyncio.gather(*(main.js_fallback_extract(url) for _ in range(3)))
                assert all(row["streamUrl"] == url + "fixture.mp4" for row in results)
                assert len(launches) == 1
                assert not main._browser.contexts
        assert main._browser is None
        print("Browser reuse and context cleanup OK")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    asyncio.run(check())
