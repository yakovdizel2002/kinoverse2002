"""Local WCinema adapter for The Sopranos. No video bytes pass through this server."""
import os
import re
import socket
import time
import unicodedata
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from HdRezkaApi import HdRezkaApi
from HdRezkaApi.search import HdRezkaSearch
from HdRezkaApi.types import Movie, TVSeries
from HdRezkaApi.errors import FetchFailed
import requests
import HdRezkaApi.api as rezka_api
import HdRezkaApi.search as rezka_search


class TimedRequests:
    @staticmethod
    def get(*args, **kwargs):
        kwargs.setdefault("timeout", 12)
        return requests.get(*args, **kwargs)

    @staticmethod
    def post(*args, **kwargs):
        kwargs.setdefault("timeout", 12)
        return requests.post(*args, **kwargs)


rezka_api.requests = TimedRequests
rezka_search.requests = TimedRequests

_getaddrinfo = socket.getaddrinfo
_dns_cache = {}


def resolve_with_fallback(host, port, *args, **kwargs):
    try:
        return _getaddrinfo(host, port, *args, **kwargs)
    except socket.gaierror:
        if host not in {"rezka.ag", "hdrezka.ag"}:
            raise
        cached = _dns_cache.get(host)
        if cached and time.monotonic() - cached[1] < 600:
            ip = cached[0]
        else:
            response = requests.get(
                "https://cloudflare-dns.com/dns-query",
                params={"name": host, "type": "A"},
                headers={"accept": "application/dns-json"},
                timeout=5,
            )
            response.raise_for_status()
            answers = response.json().get("Answer", [])
            ip = next((item["data"] for item in answers if item.get("type") == 1), None)
            if not ip:
                raise
            _dns_cache[host] = (ip, time.monotonic())
        return _getaddrinfo(ip, port, *args, **kwargs)


socket.getaddrinfo = resolve_with_fallback

app = FastAPI(title="WCinema local player")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_methods=["GET"],
    allow_headers=["*"],
)

_cached = None
_cached_at = 0
_title_cache = {}


def normalized(value):
    value = unicodedata.normalize("NFKD", value.casefold().replace("ё", "е"))
    return "".join(char for char in value if char.isalnum())


def fix_translators(rezka):
    try:
        rezka.translators
    except KeyError:
        nodes = rezka.soup.select("#translators-list [data-translator_id]")
        if not nodes:
            raise HTTPException(502, "Список озвучек не найден")
        rezka.__dict__["translators"] = {
            int(node["data-translator_id"]): {
                "name": node.get_text(" ", strip=True),
                "premium": "b-prem_translator" in node.get("class", [])
                or "b-prem_translator" in node.parent.get("class", []),
            }
            for node in nodes
        }


def find_title(title, original, year, serial):
    key = (normalized(title), normalized(original), year, serial)
    cached = _title_cache.get(key)
    if cached and time.monotonic() - cached[1] < 300:
        return cached[0]
    origin = os.getenv("REZKA_ORIGIN", "https://rezka.ag/")
    targets = {normalized(title), normalized(original)} - {""}
    for query in dict.fromkeys((original, title)):
        if not query:
            continue
        results = HdRezkaSearch(origin)(query)
        for item in results[:8]:
            rezka = HdRezkaApi(item["url"])
            if not rezka.ok or rezka.type != (TVSeries if serial else Movie):
                continue
            if year and rezka.releaseYear != year:
                continue
            names = {normalized(name) for name in rezka.names + rezka.origNames}
            if not names.intersection(targets):
                continue
            fix_translators(rezka)
            _title_cache[key] = (rezka, time.monotonic())
            return rezka
    raise HTTPException(404, "Источник для этой карточки не найден")


def load_title():
    global _cached, _cached_at
    if _cached is not None and time.monotonic() - _cached_at < 300:
        return _cached
    url = os.getenv(
        "REZKA_SOPRANOS_URL",
        "https://rezka.ag/series/crime/1888-klan-soprano-1999-latest.html",
    ).strip()
    if not url:
        origin = os.getenv("REZKA_ORIGIN", "https://rezka.ag/")
        results = HdRezkaSearch(origin)("Клан Сопрано")
        match = next(
            (item for item in results if "сопрано" in item["title"].casefold()),
            None,
        )
        if not match:
            raise HTTPException(503, "Сериал не найден. Укажите REZKA_SOPRANOS_URL.")
        url = match["url"]
    rezka = HdRezkaApi(url)
    if not rezka.ok:
        raise HTTPException(502, "Источник не ответил")
    if "сопрано" not in rezka.name.casefold() and "sopranos" not in rezka.name.casefold():
        raise HTTPException(502, "Найден другой сериал")
    # HdRezkaApi 11 expects data-translator_id on <li>; current pages put it on <a>.
    try:
        rezka.translators
    except KeyError:
        nodes = rezka.soup.select("#translators-list [data-translator_id]")
        if not nodes:
            raise HTTPException(502, "Список озвучек не найден")
        rezka.__dict__["translators"] = {
            int(node["data-translator_id"]): {
                "name": node.get_text(" ", strip=True),
                "premium": "b-prem_translator" in node.get("class", [])
                or "b-prem_translator" in node.parent.get("class", []),
            }
            for node in nodes
        }
    _cached, _cached_at = rezka, time.monotonic()
    return rezka


def catalog(rezka):
    seasons = {}
    translations = {}
    for translator_id, info in rezka.seriesInfo.items():
        name = str(info.get("translator_name") or translator_id)
        translations[str(translator_id)] = name
        for season, episodes in info.get("episodes", {}).items():
            season_number = int(season)
            if season_number < 1:
                continue
            for episode in episodes:
                episode_number = int(episode)
                if episode_number > 0:
                    seasons.setdefault(season_number, set()).add(episode_number)
    return {
        "title": rezka.name,
        "seasons": [
            {"number": season, "episodes": sorted(episodes)}
            for season, episodes in sorted(seasons.items())
        ],
        "translations": [
            {"id": translator_id, "name": name}
            for translator_id, name in translations.items()
        ],
    }


def title_payload(rezka):
    if rezka.type == TVSeries:
        return {"kind": "series", **catalog(rezka)}
    return {
        "kind": "movie",
        "title": rezka.name,
        "translations": [
            {"id": str(key), "name": value["name"]}
            for key, value in rezka.translators.items()
        ],
        "seasons": [],
    }


@app.get("/api/title")
def title_info(
    title: str = Query(min_length=1, max_length=150),
    original: str = Query(default="", max_length=150),
    year: int = Query(default=0, ge=0, le=2100),
    serial: bool = False,
):
    try:
        return title_payload(find_title(title, original, year, serial))
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Источник не ответил") from exc


@app.get("/api/stream")
def title_stream(
    title: str = Query(min_length=1, max_length=150),
    original: str = Query(default="", max_length=150),
    year: int = Query(default=0, ge=0, le=2100),
    serial: bool = False,
    season: int = Query(default=0, ge=0, le=50),
    episode: int = Query(default=0, ge=0, le=100),
    translation: str = Query(default="", max_length=30),
):
    try:
        rezka = find_title(title, original, year, serial)
        info = title_payload(rezka)
        if translation and translation not in {t["id"] for t in info["translations"]}:
            raise HTTPException(400, "Неизвестная озвучка")
        if serial:
            selected = next((s for s in info["seasons"] if s["number"] == season), None)
            if not selected or episode not in selected["episodes"]:
                raise HTTPException(404, "Серия не найдена")
            item = rezka.getStream(str(season), str(episode), translation=translation or None)
        else:
            item = rezka.getStream(translation=translation or None)
        return stream_payload(item, serial)
    except FetchFailed as exc:
        raise HTTPException(502, "Источник не отдал адрес видео") from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Не удалось получить ссылку") from exc


def video_duration(url):
    def read(start, count):
        response = requests.get(
            url,
            headers={"Range": f"bytes={start}-{start + count - 1}"},
            timeout=8,
        )
        if response.status_code != 206:
            raise ValueError("Video source does not support byte ranges")
        match = re.fullmatch(r"bytes \d+-\d+/(\d+)", response.headers.get("Content-Range", ""))
        if not match:
            raise ValueError("Video size is unavailable")
        return response.content, int(match.group(1))

    first, total = read(0, 64)
    offset = 0
    for _ in range(16):
        header = first[offset:offset + 16] if offset + 16 <= len(first) else read(offset, 16)[0]
        size = int.from_bytes(header[:4], "big")
        kind = header[4:8]
        if size == 1:
            size = int.from_bytes(header[8:16], "big")
        elif size == 0:
            size = total - offset
        if size < 8 or offset + size > total:
            raise ValueError("Invalid MP4 box")
        if kind == b"moov":
            block, _ = read(offset, min(size, 4096))
            position = block.find(b"mvhd") - 4
            if position < 0:
                raise ValueError("MP4 duration is unavailable")
            version = block[position + 8]
            if version == 0:
                scale = int.from_bytes(block[position + 20:position + 24], "big")
                duration = int.from_bytes(block[position + 24:position + 28], "big")
            else:
                scale = int.from_bytes(block[position + 28:position + 32], "big")
                duration = int.from_bytes(block[position + 32:position + 40], "big")
            if not scale:
                raise ValueError("Invalid MP4 timescale")
            return duration / scale
        offset += size
    raise ValueError("MP4 metadata was not found")


def stream_payload(item, serial=False):
    videos = getattr(item, "videos", {}) or {}
    choices = []
    for quality, urls in videos.items():
        if any(tag in quality.casefold() for tag in ("ultra", "2k", "4k")):
            continue
        for url in urls:
            parsed = urlparse(url)
            if parsed.scheme == "https" and parsed.netloc:
                choices.append({"quality": quality, "url": url})
    if not choices:
        raise HTTPException(404, "Прямой поток недоступен")
    minimum = 15 * 60 if serial else 20 * 60
    for choice in reversed(choices):
        try:
            seconds = video_duration(choice["url"])
            if seconds >= minimum:
                return {"streams": [choice], "duration": round(seconds)}
        except (requests.RequestException, ValueError):
            continue
    raise HTTPException(404, "Полное видео не найдено")


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/api/sopranos")
def sopranos():
    try:
        return catalog(load_title())
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Не удалось получить список серий") from exc


@app.get("/api/sopranos/stream")
def stream(
    season: int = Query(ge=1, le=50),
    episode: int = Query(ge=1, le=100),
    translation: str = Query(default="", max_length=30),
):
    try:
        rezka = load_title()
        info = catalog(rezka)
        selected = next((s for s in info["seasons"] if s["number"] == season), None)
        if not selected or episode not in selected["episodes"]:
            raise HTTPException(404, "Серия не найдена")
        if translation and translation not in {t["id"] for t in info["translations"]}:
            raise HTTPException(400, "Неизвестная озвучка")
        item = rezka.getStream(str(season), str(episode), translation=translation or None)
        return stream_payload(item, True)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Не удалось получить ссылку на серию") from exc

