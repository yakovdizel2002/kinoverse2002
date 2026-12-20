"""End-to-end silent MP4 playback with local HTTP range requests."""
import os
import asyncio
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch

import httpx
import imageio_ffmpeg
import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse
from playwright.sync_api import sync_playwright

import server


@patch.dict(os.environ, NO_PROXY="127.0.0.1,localhost")
def check():
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as sock:
        media = Path(tmp) / "fixture.mp4"
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error",
                        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=15",
                        "-t", "65", "-an", "-c:v", "libx264", "-preset", "ultrafast",
                        "-movflags", "+faststart", str(media)], check=True)
        app = FastAPI()

        @app.get("/fixture.mp4")
        def fixture():
            return FileResponse(media)

        app.mount("/", server.app)
        sock.bind(("127.0.0.1", 0))
        base = f"http://127.0.0.1:{sock.getsockname()[1]}"
        sock.setblocking(False)
        service = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        def serve():
            with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
                runner.run(service.serve(sockets=[sock]))
                runner.run(server._close_video_client())

        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if service.started:
                    break
                time.sleep(.05)
            assert service.started
            source = base + "/fixture.mp4"
            duration, _ = server.video_duration(source)
            assert abs(duration - 65) < .1, duration
            with patch.dict(os.environ, PUBLIC_VIDEO_BASE=""):
                url = base + server.register_video_token(source)
            server._duration_session().close()
            head = httpx.head(url, trust_env=False, timeout=15)
            size = media.stat().st_size
            assert head.status_code == 200 and int(head.headers["content-length"]) == size, head.headers
            assert "content-range" not in head.headers
            part = httpx.get(url, headers={"Range":"bytes=1024-2047"}, trust_env=False)
            assert part.status_code == 206 and part.content == media.read_bytes()[1024:2048]
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel=os.getenv("BROWSER_CHANNEL"))
                page = browser.new_page()
                page.goto(base + "/health")
                page.evaluate("""async url => {
                  const video = document.createElement('video');
                  video.src=url;
                  video.muted=true;
                  document.body.append(video);
                  await video.play();
                }""", url)
                page.wait_for_function("document.querySelector('video').currentTime > 1")
                page.evaluate("document.querySelector('video').currentTime = 47")
                page.wait_for_function("document.querySelector('video').currentTime > 48")
                browser.close()
            print("MP4 duration, HEAD, byte range, playback and seek OK", size)
        finally:
            service.should_exit = True
            thread.join(5)


if __name__ == "__main__":
    check()
