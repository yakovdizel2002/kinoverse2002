"""Local WCinema adapter for The Sopranos. No video bytes pass through this server."""
import os
import copy
from functools import wraps
from concurrent.futures import Future
import asyncio
import re
import secrets
import socket
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import urlparse
from urllib.parse import urlsplit

import httpx

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from starlette.background import BackgroundTask
from fastapi.middleware.cors import CORSMiddleware
from HdRezkaApi import HdRezkaApi
from HdRezkaApi.search import HdRezkaSearch
from HdRezkaApi.types import Movie, TVSeries
from HdRezkaApi.errors import FetchFailed
import requests
import HdRezkaApi.api as rezka_api
import HdRezkaApi.search as rezka_search


_sessions = threading.local()
_stream_pool = ThreadPoolExecutor(max_workers=16, thread_name_prefix="stream")
_stream_slots = threading.BoundedSemaphore(64)
_flights = {}
_flights_lock = threading.Lock()


def _session():
    if not hasattr(_sessions, "client"):
        _sessions.client = requests.Session()
    return _sessions.client


def _submit(fn, *args):
    if not _stream_slots.acquire(blocking=False):
        raise HTTPException(503, "Сервер занят")
    try:
        job = _stream_pool.submit(fn, *args)
    except Exception:
        _stream_slots.release()
        raise
    job.add_done_callback(lambda _: _stream_slots.release())
    return job


# hdrezka signs CDN links for the requester IP. Behind our KZ server all
# scraping runs through the Frankfurt proxy, so we forward the visitor's real
# IP to hdrezka to get links that play from the visitor's own connection.
def _visitor_ip(request):
    if request is None:
        return ""
    raw = (
        (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        or (request.headers.get("x-real-ip") or "").strip()
        or (request.headers.get("cf-connecting-ip") or "").strip()
    )
    if not re.fullmatch(r"[0-9a-fA-F:.]{3,45}", raw):
        return ""
    if re.match(r"^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:127\.)", raw, re.I):
        return ""
    return raw


def _singleflight(fn):
    @wraps(fn)
    def wrapped(request, **params):
        key = (fn, str(request.base_url), _visitor_ip(request), tuple(sorted(params.items())))
        with _flights_lock:
            owner = key not in _flights
            future = _flights.setdefault(key, Future())
        if not owner:
            try:
                return future.result(timeout=30)
            except TimeoutError as exc:
                raise HTTPException(504, "Источник не ответил") from exc
        try:
            result = fn(request, **params)
            future.set_result(result)
            return result
        except Exception as exc:
            future.set_exception(exc)
            raise
        finally:
            with _flights_lock:
                _flights.pop(key, None)
    return wrapped


class TimedRequests:
    retry_at = 0.0

    @classmethod
    def request(cls, method, *args, **kwargs):
        now = time.monotonic()
        if now < cls.retry_at:
            raise HTTPException(503, "Источник временно недоступен",
                                headers={"Retry-After": str(int(cls.retry_at - now) + 1)})
        kwargs.setdefault("timeout", (3.5, 10))
        proxy = os.getenv("REZKA_PROXY_URL")
        if proxy:
            kwargs["proxies"] = {"http": proxy, "https": proxy}
        try:
            return _session().request(method, *args, **kwargs)
        except (requests.ConnectionError, requests.Timeout) as exc:
            cls.retry_at = time.monotonic() + 30
            raise HTTPException(503, "Источник временно недоступен",
                                headers={"Retry-After": "30"}) from exc

    @classmethod
    def get(cls, *args, **kwargs):
        return cls.request("GET", *args, **kwargs)

    @classmethod
    def post(cls, *args, **kwargs):
        response = cls.request("POST", *args, **kwargs)
        action = (kwargs.get("data") or {}).get("action")
        if action and response.status_code in (502, 503, 504):
            # Keep source failures distinct from empty search results.
            response.raise_for_status()
        return response


rezka_api.requests = TimedRequests
rezka_search.requests = TimedRequests

_getaddrinfo = socket.getaddrinfo
_dns_cache = {}


def resolve_with_fallback(host, port, *args, **kwargs):
    try:
        return _getaddrinfo(host, port, *args, **kwargs)
    except socket.gaierror:
        origin_host = urlparse(os.getenv("REZKA_ORIGIN", "https://rezka.ag/")).hostname
        allowed = {"rezka.ag", "hdrezka.ag"}
        if origin_host:
            allowed.add(origin_host)
        if host not in allowed:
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


@app.get("/api/open-films/{film_id}.mp4")
def open_film(film_id: str):
    if film_id not in {"m10378", "m45745", "m9761"}:
        raise HTTPException(404)
    root = os.getenv("WC_OPEN_FILMS", "/opt/wcinema/open-films/media")
    path = os.path.join(root, film_id + ".mp4")
    if not os.path.isfile(path):
        raise HTTPException(404)
    return FileResponse(path, media_type="video/mp4")


try:
    from auth_api import router as auth_router
    app.include_router(auth_router)
except ImportError:
    pass
try:
    from watch_party import router as watch_party_router
    app.include_router(watch_party_router)
except ImportError:
    pass

_video_tokens = {}
_video_lock = threading.Lock()
_VIDEO_TOKEN_TTL = 4 * 3600
_VIDEO_TOKEN_MAX = 200
_VIDEO_CHUNK_SIZE = 64 * 1024
_TITLE_CACHE_TTL = 3600
_STREAM_CACHE_TTL = 1800
_STREAM_CACHE_MAX = 300
_stream_cache = {}
_stream_cache_lock = threading.Lock()
_source_stats = {}
_source_stats_lock = threading.Lock()
_EWMA_ALPHA = 0.3
_DEFAULT_LATENCY_MS = 1200.0
_ERROR_PENALTY_MS = 1500.0
_CB_FAIL_THRESHOLD = 3
_CB_OPEN_SEC = 30.0
_video_client = None


def _record_source_success(source_id, latency_ms):
    with _source_stats_lock:
        st = _source_stats.get(source_id) or {
            "source": source_id,
            "ewmaMs": _DEFAULT_LATENCY_MS,
            "successes": 0,
            "failures": 0,
            "consecutiveFailures": 0,
            "openUntil": 0.0,
        }
        if st["successes"] == 0 and st["failures"] == 0:
            st["ewmaMs"] = round(latency_ms)
        else:
            st["ewmaMs"] = round(_EWMA_ALPHA * latency_ms + (1 - _EWMA_ALPHA) * st["ewmaMs"])
        st["successes"] += 1
        st["consecutiveFailures"] = 0
        st["openUntil"] = 0.0
        _source_stats[source_id] = st


def _record_source_failure(source_id):
    with _source_stats_lock:
        st = _source_stats.get(source_id) or {
            "source": source_id,
            "ewmaMs": _DEFAULT_LATENCY_MS,
            "successes": 0,
            "failures": 0,
            "consecutiveFailures": 0,
            "openUntil": 0.0,
        }
        st["ewmaMs"] = min(15000, round(
            _EWMA_ALPHA * (st["ewmaMs"] + _ERROR_PENALTY_MS) + (1 - _EWMA_ALPHA) * st["ewmaMs"]
        ))
        st["failures"] += 1
        st["consecutiveFailures"] += 1
        if st["consecutiveFailures"] >= _CB_FAIL_THRESHOLD:
            st["openUntil"] = time.monotonic() + _CB_OPEN_SEC
        _source_stats[source_id] = st


_NON_RUSSIAN_VOICE_MARKERS = (
    "оригинал", "original", "субтитр", "subtitle", "украин", "укр.", "україн",
    "ukr", "англ", "english", " eng", "eng.", "грузин", "georgian", "белорус",
    "belarus", "казах", "kazakh", "татар", "tatar", "литов", "latvian", "латыш",
    "эстон", "estonian", "армян", "armenian", "азербайдж", "azerbaijan", "польск",
    "polish", "немец", "german", "француз", "french", "испан", "spanish",
    "итальян", "italian", "турец", "turkish", "араб", "arabic", "китай",
    "chinese", "корей", "korean", "япон", "japanese", "多语",
)


def _is_russian_voice(name: str) -> bool:
    low = (name or "").strip().lower()
    if not low:
        return True
    return not any(marker in low for marker in _NON_RUSSIAN_VOICE_MARKERS)


def _rank_candidates(candidates):
    now = time.monotonic()
    with _source_stats_lock:
        scored = []
        for idx, cand in enumerate(candidates):
            st = _source_stats.get(f"tr:{cand}")
            if not st:
                scored.append((0, _DEFAULT_LATENCY_MS + idx, cand))
            elif st["openUntil"] > now:
                scored.append((1, st["ewmaMs"] + idx, cand))
            else:
                scored.append((0, st["ewmaMs"], cand))
    scored.sort(key=lambda item: (item[0], item[1]))
    healthy = [cand for is_open, _, cand in scored if not is_open]
    return healthy if healthy else [cand for _, _, cand in scored]


@app.get("/api/sources/stats")
def sources_stats():
    now = time.monotonic()
    with _source_stats_lock:
        rows = []
        for st in _source_stats.values():
            rows.append({
                "source": st["source"],
                "ewmaMs": st["ewmaMs"],
                "successes": st["successes"],
                "failures": st["failures"],
                "consecutiveFailures": st["consecutiveFailures"],
                "circuit": "open" if st["openUntil"] > now else "closed",
            })
    rows.sort(key=lambda r: r["ewmaMs"])
    return {"sources": rows}

def _duration_session():
    if not hasattr(_sessions, "duration"):
        _sessions.duration = requests.Session()
    return _sessions.duration



def get_video_client():
    global _video_client
    if _video_client is None:
        _video_client = httpx.AsyncClient(
            follow_redirects=True,
            limits=httpx.Limits(
                max_connections=100,
                max_keepalive_connections=32,
                keepalive_expiry=60.0,
            ),
            timeout=httpx.Timeout(connect=10.0, read=25.0, write=25.0, pool=10.0),
        )
    return _video_client


@app.on_event("shutdown")
async def _close_video_client():
    global _video_client
    if _video_client is not None:
        await _video_client.aclose()
        _video_client = None


def proxy_video_enabled():
    return os.getenv("PROXY_VIDEO", "").strip().lower() in {"1", "true", "yes"}


def register_video_token(url, request=None):
    now = time.monotonic()
    token = secrets.token_urlsafe(24)
    with _video_lock:
        expired = [key for key, (_, ts) in _video_tokens.items() if now - ts >= _VIDEO_TOKEN_TTL]
        for key in expired:
            _video_tokens.pop(key, None)
        while len(_video_tokens) >= _VIDEO_TOKEN_MAX:
            oldest = min(_video_tokens, key=lambda key: _video_tokens[key][1])
            _video_tokens.pop(oldest, None)
        _video_tokens[token] = (url, now)
    public_base = os.getenv("PUBLIC_VIDEO_BASE", "").strip().rstrip("/")
    if public_base:
        return f"{public_base}/api/video/{token}.mp4"
    if request is not None:
        return str(request.base_url).rstrip("/") + f"/api/video/{token}.mp4"
    return f"/api/video/{token}.mp4"


def get_video_url(token):
    now = time.monotonic()
    with _video_lock:
        entry = _video_tokens.get(token)
        if not entry:
            return None
        url, ts = entry
        if now - ts >= _VIDEO_TOKEN_TTL:
            _video_tokens.pop(token, None)
            return None
        return url


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

_cached = None
_cached_at = 0
_title_cache = {}
_title_lock = threading.Lock()


def normalized(value):
    value = unicodedata.normalize("NFKD", value.casefold().replace("ё", "е"))
    return "".join(char for char in value if char.isalnum())


def normalized_title_match(value):
    cleaned = re.sub(r"\s*[\[(]?(?:тв|tv)\s*-?\s*\d+[\])]?\s*$", "", value.casefold())
    return normalized(cleaned)


def extract_year(rezka, item):
    try:
        return int(rezka.releaseYear)
    except (ValueError, TypeError, AttributeError):
        pass
    for text in (item.get("info", ""), item.get("url", ""), rezka.name or ""):
        match = re.search(r"\b(19\d{2}|20\d{2})\b", str(text))
        if match:
            return int(match.group(1))
    return 0


def fix_translators(rezka):
    try:
        rezka.translators
    except KeyError:
        nodes = rezka.soup.select("#translators-list [data-translator_id]")
        if not nodes:
            raise HTTPException(404, "Список озвучек не найден")
        rezka.__dict__["translators"] = {
            int(node["data-translator_id"]): {
                "name": node.get_text(" ", strip=True),
                "premium": "b-prem_translator" in node.get("class", [])
                or "b-prem_translator" in node.parent.get("class", []),
            }
            for node in nodes
        }


def movie_restricted(rezka):
    if getattr(rezka, "soup", None) is None:
        return False
    player = rezka.soup.select_one("#player .b-player__restricted")
    return player is not None and rezka.soup.select_one("#player #cdnplayer") is None


_verification_until = 0.0


def check_source_verification(rezka=None):
    global _verification_until
    now = time.monotonic()
    if rezka is not None:
        page_title = getattr(getattr(rezka, "soup", None), "title", None)
        if not page_title or "проверяем, что вы не бот" not in page_title.get_text(strip=True).casefold():
            return
        _verification_until = now + 30
    if now < _verification_until:
        raise HTTPException(503, "Источник видео временно требует проверку",
                            headers={"Retry-After": str(int(_verification_until - now + .99))})


def find_title(title, original, year, serial):
    key = (normalized(title), normalized(original), year, serial)
    with _title_lock:
        cached = _title_cache.get(key)
    if cached and time.monotonic() - cached[1] < _TITLE_CACHE_TTL:
        return cached[0]
    check_source_verification()
    origin = os.getenv("REZKA_ORIGIN", "https://rezka.ag/")
    targets = {normalized_title_match(title), normalized_title_match(original)} - {""}
    visited = set()

    def priority(item):
        exact = normalized_title_match(item.get("title") or "") in targets
        year_hint = bool(year and str(year) in item["url"])
        return (not exact, not year_hint)

    for query in dict.fromkeys((original, title)):
        if not query:
            continue
        results = HdRezkaSearch(origin)(query)
        # Sort cheap search hints first. Still verify type, year and aliases on the page.
        for item in sorted(results[:8], key=priority):
            if item["url"] in visited:
                continue
            visited.add(item["url"])
            try:
                rezka = HdRezkaApi(item["url"])
                check_source_verification(rezka)
                if not rezka.ok or rezka.type != (TVSeries if serial else Movie):
                    continue
                if year:
                    reported = extract_year(rezka, item)
                    # Some series list the pilot production year instead of the premiere.
                    path = urlsplit(item["url"]).path
                    premiere = serial and abs(reported - year) == 1 and re.search(
                        rf"(?<!\d){year}(?!\d)", path
                    )
                    if reported != year and not premiere:
                        continue
                names = {
                    normalized_title_match(name)
                    for name in (rezka.names + rezka.origNames)
                    if name
                }
                if not names.intersection(targets):
                    continue
                fix_translators(rezka)
            except HTTPException:
                raise
            except (ValueError, KeyError, AttributeError):
                continue
            with _title_lock:
                if key not in _title_cache and len(_title_cache) >= 64:
                    _title_cache.pop(next(iter(_title_cache)))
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


_episode_locks = [threading.Lock() for _ in range(32)]


def _episode_catalog(rezka):
    # The upstream cached property loads every voice serially and loses the
    # whole result on a single malformed response. Isolate each lookup.
    with _episode_locks[hash(rezka.url) % len(_episode_locks)]:
        cached = rezka.__dict__.get("seriesInfo")
        if cached and time.monotonic() < getattr(rezka, "_episodes_until", float("inf")):
            return cached
        voices = {key: value for key, value in rezka.translators.items()
                  if not value.get("premium")}

        def read_voice(key):
            client = copy.copy(rezka)
            client.__dict__.pop("seriesInfo", None)
            client.__dict__["translators"] = {key: voices[key]}
            return client.seriesInfo.get(key)

        found = {}
        failed = False
        keys = list(voices)
        deadline = time.monotonic() + 9
        for offset in range(0, len(keys), 2):
            if time.monotonic() >= deadline:
                failed = True
                break
            jobs = {_submit(read_voice, key): key for key in keys[offset:offset+2]}
            try:
                for job in as_completed(jobs, timeout=max(0, deadline - time.monotonic())):
                    if job.exception():
                        failed = True
                        continue
                    data = job.result()
                    if data and data.get("episodes"):
                        found[jobs[job]] = data
            except TimeoutError:
                failed = True
                break
        if not found and keys and failed and time.monotonic() + 1 < deadline:
            time.sleep(1)
            try:
                entry = read_voice(keys[0])
                if entry:
                    found[keys[0]] = entry
            except requests.RequestException:
                pass
        if not found:
            if cached:
                return cached
            raise HTTPException(502 if failed else 404, "Не удалось получить серии")
        ordered = {key: found[key] for key in keys if key in found}
        rezka.__dict__["seriesInfo"] = ordered
        rezka.__dict__.pop("episodesInfo", None)
        rezka._episodes_until = time.monotonic() + (90 if failed else 1800)
        return ordered


def catalog(rezka):
    seasons = {}
    translations = {}
    for translator_id, info in _episode_catalog(rezka).items():
        name = str(info.get("translator_name") or translator_id)
        translations[str(translator_id)] = name
        for season, episodes in info.get("episodes", {}).items():
            season_number = int(season)
            if season_number < 1:
                continue
            for episode in episodes:
                episode_number = int(episode)
                if episode_number > 0:
                    seasons.setdefault(season_number, {}).setdefault(episode_number, []).append(str(translator_id))
    return {
        "title": rezka.name,
        "seasons": [
            {"number": season, "episodes": sorted(episodes), "voices": episodes}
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
            for key, value in rezka.translators.items() if not value.get("premium")
        ],
        "seasons": [],
    }


@app.get("/api/title")
@_singleflight
def title_info(
    request: Request,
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
@_singleflight
def title_stream(
    request: Request,
    title: str = Query(min_length=1, max_length=150),
    original: str = Query(default="", max_length=150),
    year: int = Query(default=0, ge=0, le=2100),
    serial: bool = False,
    season: int = Query(default=0, ge=0, le=50),
    episode: int = Query(default=0, ge=0, le=10000),
    translation: str = Query(default="", max_length=30),
    fast: bool = False,
    refresh: bool = False,
):
    try:
        auto_mode = fast or translation in ("", "auto")
        req_translation = "" if translation == "auto" else translation
        visitor = _visitor_ip(request)
        stream_key = (
            str(request.base_url),
            visitor,
            normalized(title),
            normalized(original),
            year,
            serial,
            season,
            episode,
            (auto_mode, req_translation),
        )
        now = time.monotonic()
        with _stream_cache_lock:
            cached_stream = _stream_cache.get(stream_key)
            if cached_stream and now - cached_stream[1] < _STREAM_CACHE_TTL and not refresh:
                cached_payload = cached_stream[0]
                if not proxy_video_enabled():
                    return cached_payload
                # Verify proxy token is still alive before returning cached payload
                cached_url = cached_payload["streams"][0]["url"]
                m_tok = re.search(r"/api/video/([^/]+)\.mp4$", cached_url)
                if m_tok and get_video_url(m_tok.group(1)):
                    return cached_payload
                _stream_cache.pop(stream_key, None)

        def save_stream_cache(payload):
            with _stream_cache_lock:
                if stream_key not in _stream_cache and len(_stream_cache) >= _STREAM_CACHE_MAX:
                    oldest = min(_stream_cache, key=lambda k: _stream_cache[k][1])
                    _stream_cache.pop(oldest, None)
                _stream_cache[stream_key] = (payload, time.monotonic())
            return payload

        rezka = find_title(title, original, year, serial)
        # A restriction replaces the entire movie player, independent of voice.
        if not serial and movie_restricted(rezka):
            raise HTTPException(404, "Видео пока недоступно")
        info = title_payload(rezka)
        available = [t["id"] for t in info["translations"]]
        if serial:
            selected = next((s for s in info["seasons"] if s["number"] == season), None)
            if not selected or episode not in selected["episodes"]:
                raise HTTPException(404, "Серия не найдена")
            available = selected.get("voices", {}).get(episode, available)
        if not available:
            raise HTTPException(404, "Видео пока нет")
        if req_translation not in available:
            req_translation = ""
            auto_mode = True
        candidates = list(available)
        if not req_translation:
            voice_names = {
                str(t.get("id")): str(t.get("name") or "")
                for t in info.get("translations", [])
            }
            russian_candidates = [
                c for c in candidates
                if _is_russian_voice(voice_names.get(str(c), ""))
            ]
            if russian_candidates:
                candidates = russian_candidates

        proxy_url = (os.getenv("REZKA_PROXY_URL") or "").strip()

        def try_candidate(cand):
            started = time.monotonic()
            source_id = f"tr:{cand}"
            try:
                client = copy.copy(rezka)
                for attr in ("cookies", "HEADERS", "proxy"):
                    if hasattr(client, attr):
                        setattr(client, attr, copy.deepcopy(getattr(client, attr)))
                probe_client = None
                if visitor and proxy_url:
                    probe_client = copy.copy(rezka)
                    for attr in ("cookies", "HEADERS", "proxy"):
                        if hasattr(probe_client, attr):
                            setattr(probe_client, attr, copy.deepcopy(getattr(probe_client, attr)))
                    client.HEADERS = {**client.HEADERS, "CF-Connecting-IP": visitor}
                if serial:
                    item = client.getStream(str(season), str(episode), translation=cand or None)
                    probe_item = (
                        probe_client.getStream(str(season), str(episode), translation=cand or None)
                        if probe_client is not None else None
                    )
                else:
                    item = client.getStream(translation=cand or None)
                    probe_item = (
                        probe_client.getStream(translation=cand or None)
                        if probe_client is not None else None
                    )
                payload = stream_payload(
                    item, serial, request,
                    probe_item=probe_item,
                    probe_proxy=proxy_url or None,
                )
                latency_ms = round((time.monotonic() - started) * 1000)
                _record_source_success(source_id, latency_ms)
                primary_url = payload["streams"][0]["url"]
                quality = payload["streams"][0]["quality"]
                stype = "hls" if ".m3u8" in primary_url.lower() else "mp4"
                payload["translation"] = cand
                payload["latencyMs"] = latency_ms
                payload["streamUrl"] = primary_url
                payload["mirrors"] = [{
                    "source": source_id,
                    "translation": cand,
                    "url": primary_url,
                    "latencyMs": latency_ms,
                    "quality": quality,
                    "type": stype,
                }]
                return payload
            except Exception:
                _record_source_failure(source_id)
                raise

        # Race top EWMA-ranked candidates concurrently when auto/fast mode is requested.
        # Immediately return the fastest healthy mirror and hydrate backup mirrors in background.
        if auto_mode:
            ranked = _rank_candidates(candidates)
            if refresh and cached_stream:
                old_voice = cached_stream[0].get("translation")
                ranked.sort(key=lambda c: c == old_voice)
                req_translation = ""
            if req_translation:
                ranked = [req_translation] + [c for c in ranked if c != req_translation]
            race = ranked[:3]
            end = time.monotonic() + 14
            last_error = None
            winner = None
            for attempt in range(2):
                if attempt:
                    if time.monotonic() + 1.2 >= end:
                        break
                    alternatives = [c for c in candidates if c not in race]
                    if not alternatives and isinstance(last_error, FetchFailed):
                        break
                    time.sleep(1.1)
                    race = (alternatives or race)[:2]
                futures = [_submit(try_candidate, c) for c in race]
                try:
                    for fut in as_completed(futures, timeout=max(0, end - time.monotonic())):
                        try:
                            winner = fut.result()
                        except Exception as exc:
                            last_error = exc
                            continue
                        if req_translation and race[0] == req_translation and fut is not futures[0]:
                            try:
                                winner = futures[0].result(timeout=min(.65, max(0, end - time.monotonic())))
                                fut = futures[0]
                            except Exception:
                                pass  # Keep the working alternative.
                        break
                except TimeoutError as exc:
                    raise HTTPException(504, "Источник не ответил") from exc
                if winner:
                    break
            if not winner:
                raise last_error or HTTPException(404, "Видео пока нет")
            save_stream_cache(winner)

            others = [job for job in futures if job is not fut]
            deadline = time.monotonic() + 6

            def publish(ready):
                ordered = sorted(ready.values(), key=lambda row: (
                    row["streamUrl"] != winner["streamUrl"], row["latencyMs"]
                ))
                mirrors = [row["mirrors"][0] for row in ordered]
                # Keep the entire quality ladder from the selected translation.
                save_stream_cache({**ordered[0], "mirrors": mirrors,
                                   "translation": mirrors[0].get("translation")})

            # Publish completed backups without occupying a worker waiting for slow peers.
            ready = {winner["streamUrl"]: winner}
            ready_lock = threading.Lock()

            def hydrate(job):
                if job.cancelled() or job.exception() or time.monotonic() > deadline:
                    return
                result = job.result()
                with ready_lock:
                    ready.setdefault(result["streamUrl"], result)
                    publish(ready)

            for job in others:
                job.add_done_callback(hydrate)
            return winner

        return save_stream_cache(try_candidate(req_translation))
    except FetchFailed as exc:
        raise HTTPException(404, "Видео пока нет") from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Не удалось получить ссылку") from exc


def video_duration(url, proxy=None):
    final_url = url
    proxy_kwargs = {"proxies": {"http": proxy, "https": proxy}} if proxy else {}

    def read(start, count):
        nonlocal final_url
        with _duration_session().get(
            final_url,
            headers={"Range": f"bytes={start}-{start + count - 1}", "Accept-Encoding": "identity"},
            timeout=8,
            allow_redirects=True,
            stream=True,
            **proxy_kwargs,
        ) as response:
            final_url = response.url or final_url
            if response.status_code != 206:
                raise ValueError("Video source does not support byte ranges")
            match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
            if not match or int(match[1]) != start or int(match[2]) >= start + count:
                raise ValueError("Invalid byte range")
            content = response.raw.read(count + 1)
            if len(content) != int(match[2]) - start + 1:
                raise ValueError("Incomplete byte range")
            return content, int(match[3])

    first, total = read(0, 65536)
    offset = 0
    for _ in range(16):
        if offset + 16 <= len(first):
            header = first[offset:offset + 16]
        else:
            header = read(offset, 16)[0]
        size = int.from_bytes(header[:4], "big")
        kind = header[4:8]
        if size == 1:
            size = int.from_bytes(header[8:16], "big")
        elif size == 0:
            size = total - offset
        if size < 8 or offset + size > total:
            raise ValueError("Invalid MP4 box")
        if kind == b"moov":
            end = offset + min(size, 4096)
            block = first[offset:end] if end <= len(first) else read(offset, min(size, 4096))[0]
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
            return duration / scale, final_url
        offset += size
    raise ValueError("MP4 metadata was not found")


def stream_payload(item, serial=False, request=None, probe_item=None, probe_proxy=None):
    videos = getattr(item, "videos", {}) or {}
    probe_videos = getattr(probe_item, "videos", {}) if probe_item is not None else videos
    choices = []
    for quality, urls in videos.items():
        if any(tag in quality.casefold() for tag in ("ultra", "2k", "4k")):
            continue
        probe_urls = probe_videos.get(quality) or []
        for index, url in enumerate(urls):
            parsed = urlparse(url)
            if parsed.scheme == "https" and parsed.netloc:
                probe_url = probe_urls[index] if index < len(probe_urls) else (
                    probe_urls[0] if probe_urls else url
                )
                choices.append({"quality": quality, "url": url, "probe": probe_url})
    if not choices:
        raise HTTPException(404, "Прямой поток недоступен")
    minimum = 15 * 60 if serial else 20 * 60
    use_proxy = proxy_video_enabled()
    # Start with a moderate bitrate, keeping other resolutions for unavailable files.
    def quality_order(choice):
        match = re.search(r"\d+", choice["quality"])
        return {720: 0, 480: 1, 1080: 2, 360: 3}.get(int(match[0]) if match else 0, 4)

    failed_probe = False
    for choice in sorted(choices, key=quality_order):
        try:
            seconds, _resolved_url = video_duration(choice["probe"], proxy=probe_proxy)
            if seconds >= minimum:
                stream_url = (
                    register_video_token(choice["url"], request)
                    if use_proxy
                    else choice["url"]
                )
                return {
                    "streams": [{"quality": choice["quality"], "url": stream_url}],
                    "duration": round(seconds),
                }
        except (requests.RequestException, ValueError):
            failed_probe = True
    if failed_probe:
        raise HTTPException(502, "Не удалось проверить видео")
    raise HTTPException(404, "Полное видео не найдено")


def _proxy_response_headers(upstream):
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-transform",
    }
    for name in ("Content-Type", "Content-Length", "Content-Range"):
        value = upstream.headers.get(name)
        if value:
            headers[name] = value
    headers.setdefault("Content-Type", "video/mp4")
    return headers


@app.api_route("/api/video/{token}.mp4", methods=["GET", "HEAD"])
async def proxy_video(token: str, request: Request):
    url = get_video_url(token)
    if not url:
        raise HTTPException(404, "Ссылка на видео устарела")
    upstream_headers = {"Accept-Encoding": "identity"}
    range_header = request.headers.get("range")
    if request.method == "HEAD":
        upstream_headers["Range"] = "bytes=0-0"
    elif range_header:
        # Bound open-ended read-ahead without changing explicit seeks or suffix ranges.
        open_range = re.fullmatch(r"bytes=(\d{1,18})-", range_header)
        if open_range:
            start = int(open_range[1])
            range_header = f"bytes={start}-{start + 4 * 1024 * 1024 - 1}"
        upstream_headers["Range"] = range_header

    client = get_video_client()
    started = time.monotonic()
    req = client.build_request("GET", url, headers=upstream_headers)
    try:
        upstream = await client.send(req, stream=True)
    except httpx.HTTPError as exc:
        _player_log.warning(
            "video proxy connect error host=%s range=%s err=%s",
            urlsplit(url).hostname,
            range_header or "-",
            type(exc).__name__,
        )
        raise HTTPException(502, "Не удалось подключиться к видеопотоку") from exc

    if upstream.status_code not in (200, 206, 416):
        status = upstream.status_code
        await upstream.aclose()
        _player_log.warning(
            "video proxy bad status=%s host=%s range=%s",
            status,
            urlsplit(url).hostname,
            range_header or "-",
        )
        raise HTTPException(502, f"Видеопоток недоступен ({status})")

    headers = _proxy_response_headers(upstream)
    elapsed_ms = round((time.monotonic() - started) * 1000)
    if elapsed_ms > 1500:
        _player_log.info(
            "video proxy slow ttfb=%sms status=%s host=%s range=%s",
            elapsed_ms,
            upstream.status_code,
            urlsplit(url).hostname,
            range_header or "-",
        )
    if request.method == "HEAD":
        await upstream.aclose()
        if upstream.status_code == 206:
            # The one-byte probe describes a slice, but HEAD describes the whole file.
            match = re.fullmatch(r"bytes 0-0/(\d+)", headers.pop("Content-Range", ""))
            if not match:
                raise HTTPException(502, "Не удалось определить размер видео")
            headers["Content-Length"] = match[1]
        elif upstream.status_code == 416:
            return Response(status_code=416, headers=headers)
        response = Response(status_code=200, headers=headers)
        if "Content-Length" not in headers:
            del response.headers["content-length"]
        return response

    async def iter_bytes():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=_VIDEO_CHUNK_SIZE):
                if chunk:
                    yield chunk
        except httpx.HTTPError as exc:
            _player_log.warning(
                "video proxy stream error host=%s range=%s err=%s",
                urlsplit(url).hostname,
                range_header or "-",
                type(exc).__name__,
            )
        finally:
            await upstream.aclose()

    return StreamingResponse(
        iter_bytes(),
        status_code=upstream.status_code,
        headers=headers,
        media_type=headers.get("Content-Type", "video/mp4"),
        background=BackgroundTask(upstream.aclose),
    )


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
    request: Request,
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
        return stream_payload(
            item, True, request,
            probe_proxy=(os.getenv("REZKA_PROXY_URL") or "").strip() or None,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Не удалось получить ссылку на серию") from exc

