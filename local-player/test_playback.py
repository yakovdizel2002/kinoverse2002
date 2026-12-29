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


def check_card(browser, base, video_url):
    bundle = subprocess.check_output(
        ["node", "--input-type=module", "-e", """
        import {build} from "esbuild";
        const bundle = await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
          import {createRoot} from "react-dom/client";
          import {CardPlayback} from "./app/library";
          const root=createRoot(document.body.appendChild(document.createElement("main")));
          root.render(<CardPlayback profile="test" en={false} film={window.fixtureFilm}/>);
        `},bundle:true,jsx:"automatic",write:false,define:{"process.env":"{}"}});
        process.stdout.write(bundle.outputFiles[0].text);
        """], cwd=Path(__file__).resolve().parents[1]).decode()

    class Source:
        def getStream(self, *args, translation):
            return translation

    for name, previous, expected in [
        ("Movie", None, 0), ("Fresh", None, 101),
        ("Resume", (102, False), 102), ("Completed", (101, True), 102),
    ]:
        serial = name != "Movie"
        info = {"kind": "series" if serial else "movie",
                "translations": [{"id":"1","name":"A"}],
                "seasons": [{"number":1,"episodes":[101,102]}] if serial else []}
        page = browser.new_page(viewport={"width":390,"height":844},is_mobile=True)
        page.set_default_timeout(6000)
        page.goto(base + "/health")
        page.evaluate("""([name, serial, previous]) => {
          const film = window.fixtureFilm = [serial?"t987654":"m987654",name,2024,0,0,0,""];
          if (name === "Fresh") localStorage.setItem("test-play-t987654", "20");
          if (previous) localStorage.setItem("wc-history-v1:test", JSON.stringify([{
            film, season:1, episode:previous[0], done:previous[1], position:10,
            duration:65, updated:Date.now(), voice:"1"
          }]));
          const original = window.fetch;
          window.requests = [];
          window.fetch = (input, options) => {
            const url = new URL(input, location.href);
            window.requests.push(url.pathname+url.search);
            return original(url.pathname+url.search, options);
          };
          if(name === "Completed") {
            const play = HTMLMediaElement.prototype.play;
            HTMLMediaElement.prototype.play = function() {
              if (!this.muted) return Promise.reject(new DOMException("blocked","NotAllowedError"));
              return play.call(this);
            };
          }
          document.addEventListener("click",()=>window.start=performance.now(),{once:true});
          document.addEventListener("playing",()=>window.elapsed=performance.now()-window.start,true);
          document.addEventListener("loadedmetadata",event=>{
            event.target.requestVideoFrameCallback(()=>window.frame=performance.now()-window.start);
          },true);
        }""", [name,serial,previous])
        def lookup(*args):
            time.sleep(.25)
            return Source()

        with patch.object(server,"find_title",lookup), \
             patch.object(server,"title_payload",return_value=info), \
             patch.object(server,"stream_payload",return_value={
                 "streams":[{"quality":"180p","url":video_url}]}):
            page.add_script_tag(content=bundle)
            page.wait_for_function("window.requests.length === 1")
            if name != "Fresh":
                page.wait_for_timeout(450)
            assert page.evaluate("window.requests.length") == 1
            page.locator(".catalogPlayer > button").click()
            page.wait_for_function("window.frame > 0 && window.elapsed > 0 && document.querySelector('video').currentTime > .1")
            requests = page.evaluate("window.requests.filter(url => /^\\/api\\/(title|stream)\\?/.test(url))")
            assert len(requests) == 2 and f"episode={expected}&" in requests[1], requests
            if name == "Fresh":
                assert page.locator("video").evaluate("v=>v.currentTime") < 5
            if name == "Movie":
                page.get_by_role("button", name="Скорость", exact=True).click()
                page.get_by_role("button", name="Статистика видео", exact=True).click()
                page.wait_for_function("/Показ кадров\\/с: (1[0-9]|[2-9][0-9])/.test(document.querySelector('.wcStats')?.textContent || '')")
                assert "Пропущено кадров" in page.locator(".wcStats").inner_text()
                page.get_by_role("button", name="Скорость", exact=True).click()
                page.get_by_role("button", name="Статистика видео", exact=True).click()
                assert page.locator(".wcStats").count() == 0
                page.get_by_role("button", name="Скорость", exact=True).click()
                page.get_by_role("button", name="1.5×", exact=True).click()
                assert page.locator("video").evaluate("v=>v.playbackRate") == 1.5
            if name == "Resume":
                assert page.locator("video").evaluate("v=>v.currentTime") >= 10
            if name == "Completed":
                page.get_by_text("Включить звук", exact=True).click()
                assert not page.locator("video").evaluate("v=>v.muted")
            print(name, "click to playing (ms)", round(page.evaluate("window.elapsed")),
                  "first frame (ms)", round(page.evaluate("window.frame")))
        page.close()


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
                browser = pw.chromium.launch(executable_path=os.getenv("CHROME_BIN"), channel=os.getenv("BROWSER_CHANNEL"))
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
                check_card(browser, base, url)
                browser.close()
            print("MP4 duration, HEAD, byte range, playback and seek OK", size)
        finally:
            service.should_exit = True
            thread.join(5)


if __name__ == "__main__":
    check()
