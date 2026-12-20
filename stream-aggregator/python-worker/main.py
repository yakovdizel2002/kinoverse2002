"""Fast in-process yt-dlp extraction worker for stream-aggregator.

No subprocess cold starts: yt-dlp runs inside the Python process via
a fixed thread pool bounded by asyncio.Semaphore.
"""
import asyncio
from contextlib import asynccontextmanager
from concurrent.futures import ThreadPoolExecutor
import os
import time
from typing import Any
from urllib.parse import urlparse

from fastapi.responses import JSONResponse
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

try:
    import yt_dlp
except ImportError:  # pragma: no cover
    yt_dlp = None

_browser = _driver = None
_browser_lock = asyncio.Lock()


@asynccontextmanager
async def lifespan(app):
    global _browser, _driver
    try:
        yield
    finally:
        _executor.shutdown(wait=False, cancel_futures=True)
        if _browser:
            await _browser.close()
            _browser = None
        if _driver:
            await _driver.stop()
            _driver = None


app = FastAPI(lifespan=lifespan, title="Stream Aggregator Python Worker")

_MAX_CONCURRENCY = int(os.getenv("YTDLP_CONCURRENCY", "6"))
_EXTRACT_TIMEOUT = float(os.getenv("YTDLP_TIMEOUT_SEC", "6.0"))
_ENABLE_JS_FALLBACK = os.getenv("ENABLE_PLAYWRIGHT_FALLBACK", "").strip().lower() in {
    "1",
    "true",
    "yes",
}
_semaphore = asyncio.Semaphore(_MAX_CONCURRENCY)
_executor = ThreadPoolExecutor(max_workers=_MAX_CONCURRENCY)

# Prefer HLS / adaptive streams before heavy progressive MP4 files.
_BASE_YTDLP_OPTS: dict[str, Any] = {
    "quiet": True,
    "no_warnings": True,
    "skip_download": True,
    "noplaylist": True,
    "extract_flat": False,
    "ignoreerrors": False,
    "socket_timeout": 5,
    "retries": 1,
    "format": "best[protocol*=m3u8]/best[ext=m3u8]/best[ext=mp4]/best",
}


class ExtractRequest(BaseModel):
    url: str = Field(min_length=4, max_length=2048)
    source: str = Field(default="default", max_length=64)
    preferHls: bool = True
    allowJsFallback: bool = False


def _detect_stream_type(url: str, protocol: str = "", ext: str = "") -> str:
    low_url = (url or "").lower()
    low_proto = (protocol or "").lower()
    low_ext = (ext or "").lower()
    if ".m3u8" in low_url or "m3u8" in low_proto or low_ext == "m3u8":
        return "hls"
    if ".mpd" in low_url or "dash" in low_proto:
        return "dash"
    return "mp4"


def _pick_best_format(info: dict[str, Any], prefer_hls: bool = True) -> dict[str, Any] | None:
    """Pick the best direct playable stream, preferring HLS (.m3u8) over MP4."""
    direct_url = info.get("url")
    formats = info.get("formats") or []

    candidates: list[tuple[int, int, dict[str, Any]]] = []
    for fmt in formats:
        url = fmt.get("url")
        if not url or not url.startswith(("https://", "http://")):
            continue
        # Skip audio-only or video-only split DASH tracks unless manifest.
        vcodec = fmt.get("vcodec") or ""
        acodec = fmt.get("acodec") or ""
        stype = _detect_stream_type(url, fmt.get("protocol", ""), fmt.get("ext", ""))
        if stype == "mp4" and (vcodec == "none" or acodec == "none"):
            continue
        height = int(fmt.get("height") or 0)
        if prefer_hls:
            prio = 3 if stype == "hls" else 2 if stype == "dash" else 1
        else:
            prio = 3 if stype == "mp4" else 2 if stype == "hls" else 1
        candidates.append((prio, height, {
            "url": url,
            "type": stype,
            "quality": f"{height}p" if height else (fmt.get("format_note") or stype.upper()),
            "headers": fmt.get("http_headers") or {},
        }))

    if candidates:
        candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return candidates[0][2]

    if direct_url and direct_url.startswith(("https://", "http://")):
        stype = _detect_stream_type(direct_url, info.get("protocol", ""), info.get("ext", ""))
        return {
            "url": direct_url,
            "type": stype,
            "quality": str(info.get("format_note") or stype.upper()),
            "headers": info.get("http_headers") or {},
        }
    return None


def _extract_sync(url: str, prefer_hls: bool) -> dict[str, Any]:
    if yt_dlp is None:
        raise RuntimeError("yt-dlp is not installed in this environment")
    opts = dict(_BASE_YTDLP_OPTS)
    if not prefer_hls:
        opts["format"] = "best[ext=mp4]/best[protocol*=m3u8]/best"
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        raise ValueError("Empty extractor response")
    if "entries" in info and info["entries"]:
        info = next((e for e in info["entries"] if e), None)
        if not info:
            raise ValueError("No playable entries found")
    picked = _pick_best_format(info, prefer_hls=prefer_hls)
    if not picked:
        raise ValueError("No direct stream URL found")
    return {
        "title": info.get("title") or "",
        "duration": info.get("duration"),
        "streamUrl": picked["url"],
        "type": picked["type"],
        "quality": picked["quality"],
        "requiresHeaders": bool(
            picked["headers"].get("Referer") or picked["headers"].get("Cookie")
        ),
        "referer": picked["headers"].get("Referer"),
    }


async def js_fallback_extract(url: str) -> dict[str, Any]:
    """Extension point for heavy JS sites using Playwright network interception.

    Enable with ENABLE_PLAYWRIGHT_FALLBACK=1 and install playwright + chromium.
    Intercepts first .m3u8 or .mp4 response URL without downloading media bytes.
    """
    if not _ENABLE_JS_FALLBACK:
        raise HTTPException(
            501,
            "Playwright fallback is disabled (set ENABLE_PLAYWRIGHT_FALLBACK=1)",
        )
    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise HTTPException(501, "Playwright is not installed") from exc

    found: dict[str, str] = {}
    global _driver, _browser
    async with _browser_lock:
        if _driver is None:
            _driver = await async_playwright().start()
        if _browser is None or not _browser.is_connected():
            _browser = await _driver.chromium.launch(headless=True)
        browser = _browser
    context = await browser.new_context()
    try:
        page = await context.new_page()

        def on_response(resp):
            if found:
                return
            rurl = resp.url.lower()
            if ".m3u8" in rurl:
                found["url"] = resp.url
                found["type"] = "hls"
            elif ".mp4" in rurl and resp.status in (200, 206):
                found["url"] = resp.url
                found["type"] = "mp4"

        page.on("response", on_response)
        await page.goto(url, wait_until="domcontentloaded", timeout=8000)
        for _ in range(20):
            if found:
                break
            await asyncio.sleep(0.25)
        title = await page.title()
    finally:
        await context.close()

    if not found:
        raise ValueError("JS fallback did not capture any .m3u8/.mp4 stream")
    return {
        "title": title or "",
        "duration": None,
        "streamUrl": found["url"],
        "type": found["type"],
        "quality": found["type"].upper(),
        "requiresHeaders": False,
        "referer": None,
    }


@app.exception_handler(TimeoutError)
async def timeout_response(request, exc):
    return JSONResponse({"detail": "Extraction timed out"}, status_code=504)


@app.get("/health")
async def health():
    return {
        "ok": True,
        "ytdlpAvailable": yt_dlp is not None,
        "maxConcurrency": _MAX_CONCURRENCY,
        "jsFallbackEnabled": _ENABLE_JS_FALLBACK,
    }


@app.post("/extract")
async def extract_post(body: ExtractRequest):
    parsed = urlparse(body.url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(400, "Invalid source URL")

    started = time.monotonic()
    async with asyncio.timeout(_EXTRACT_TIMEOUT), _semaphore:
        try:
            result = await asyncio.wait_for(
                asyncio.get_running_loop().run_in_executor(_executor, _extract_sync, body.url, body.preferHls),
                timeout=_EXTRACT_TIMEOUT * (0.65 if body.allowJsFallback and _ENABLE_JS_FALLBACK else 0.95),
            )
        except Exception as primary_exc:
            if body.allowJsFallback and _ENABLE_JS_FALLBACK:
                try:
                    result = await js_fallback_extract(body.url)
                except HTTPException:
                    raise
                except Exception as fb_exc:
                    raise HTTPException(502, f"Extraction failed: {fb_exc}") from fb_exc
            elif isinstance(primary_exc, asyncio.TimeoutError):
                raise HTTPException(504, "Extraction timed out") from primary_exc
            else:
                raise HTTPException(502, f"Extraction failed: {primary_exc}") from primary_exc

    latency_ms = round((time.monotonic() - started) * 1000)
    return {
        "source": body.source,
        "latencyMs": latency_ms,
        **result,
    }


@app.get("/extract")
async def extract_get(
    url: str = Query(min_length=4, max_length=2048),
    source: str = Query(default="default", max_length=64),
    preferHls: bool = True,
    allowJsFallback: bool = False,
):
    return await extract_post(
        ExtractRequest(
            url=url,
            source=source,
            preferHls=preferHls,
            allowJsFallback=allowJsFallback,
        )
    )
