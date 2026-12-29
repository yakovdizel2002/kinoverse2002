"""WCinema Watch Party: real-time room state, WebSocket sync, and chat."""
import asyncio
import hmac
import json
import logging
import os
import secrets
import time
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from moderation import store, identity, client_ip, bearer, require_admin

router = APIRouter(prefix="/api/party", tags=["party"])

_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_ROOM_TTL = 6 * 3600
_EMPTY_ROOM_TTL = 30 * 60
_MAX_ROOMS = 500
_MAX_CHAT = 50

_rooms: dict[str, dict[str, Any]] = {}
_rooms_lock = asyncio.Lock()

# === Global public chat (accessible to guests & signed-in users) ===
_GLOBAL_CHAT_FILE = os.getenv(
    "WC_GLOBAL_CHAT_FILE",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "global_chat.json"),
)
_MAX_GLOBAL_CHAT = 100
_global_chat_lock = asyncio.Lock()
_global_clients: dict[str, WebSocket] = {}


def _load_global_chat():
    store.import_legacy(_GLOBAL_CHAT_FILE, "global")
    return store.visible("global", 100)


_global_chat = _load_global_chat()


async def _socket_user(ws, msg):
    store.check_ip(client_ip(ws))
    token = msg.get("sessionToken", getattr(ws.state, "session_token", ""))
    user = await identity(token)
    ws.state.session_token = token
    ws.state.user_id = user["id"] if user else None
    return user


async def _broadcast_global(message: dict[str, Any]) -> None:
    clients = _global_clients
    async def send(cid, participant):
        ws = participant
        try:
            await asyncio.wait_for(ws.send_json(message), timeout=2)
        except Exception:
            if clients.get(cid) is participant:
                clients.pop(cid, None)

    await asyncio.gather(*(send(cid, p) for cid, p in list(clients.items())
                           ))


def _now() -> float:
    return time.time()


def _clean_code(code: str) -> str:
    return "".join(ch for ch in (code or "").upper() if ch in _ALPHABET)[:10]


def _generate_code() -> str:
    for _ in range(50):
        code = "".join(secrets.choice(_ALPHABET) for _ in range(6))
        if code not in _rooms:
            return code
    return secrets.token_hex(4).upper()


def _live_position(state: dict[str, Any], at: float | None = None) -> float:
    now = _now() if at is None else at
    pos = float(state.get("position", 0.0) or 0.0)
    if state.get("playing"):
        elapsed = max(0.0, now - float(state.get("updatedAt", now)))
        rate = float(state.get("playbackRate", 1.0) or 1.0)
        return round(pos + elapsed * rate, 3)
    return round(pos, 3)


def _participants_payload(room: dict[str, Any]) -> list[dict[str, Any]]:
    host_id = room.get("hostId")
    return [
        {
            "id": cid,
            "name": p["name"],
            "username": p.get("username"),
            "isHost": cid == host_id,
            "joinedAt": p["joinedAt"],
        }
        for cid, p in room["participants"].items()
    ]


def _snapshot_payload(room: dict[str, Any]) -> dict[str, Any]:
    now = _now()
    state = room["state"]
    return {
        "type": "snapshot",
        "code": room["code"],
        "serverTime": now,
        "hostOnly": room["hostOnly"],
        "hostId": room.get("hostId"),
        "film": room["film"],
        "state": {
            **state,
            "computedPosition": _live_position(state, now),
        },
        "participants": _participants_payload(room),
        "chat": room["chat"][-20:],
    }


def _cleanup_rooms_locked(now: float) -> None:
    stale = []
    for code, room in _rooms.items():
        idle = now - room["lastActivity"]
        if idle > _ROOM_TTL:
            stale.append(code)
        elif not room["participants"] and (now - room["emptySince"]) > _EMPTY_ROOM_TTL:
            stale.append(code)
    for code in stale:
        _rooms.pop(code, None)


async def _broadcast(room: dict[str, Any], message: dict[str, Any], exclude: str | None = None) -> None:
    clients = room["participants"]
    async def send(cid, participant):
        ws = participant["ws"]
        try:
            await asyncio.wait_for(ws.send_json(message), timeout=2)
        except Exception:
            if clients.get(cid) is participant:
                clients.pop(cid, None)

    await asyncio.gather(*(send(cid, p) for cid, p in list(clients.items())
                           if cid != exclude))


class FilmRef(BaseModel):
    id: str = Field(min_length=1, max_length=32)
    title: str = Field(min_length=1, max_length=150)
    original: str = Field(default="", max_length=150)
    year: int = Field(default=0, ge=0, le=2100)
    serial: bool = False
    season: int = Field(default=0, ge=0, le=50)
    episode: int = Field(default=0, ge=0, le=10000)
    translation: str = Field(default="", max_length=32)


class CreateRoomBody(BaseModel):
    film: FilmRef
    hostOnly: bool = False
    position: float = Field(default=0.0, ge=0.0, le=86400.0)


@router.post("/rooms")
async def create_room(body: CreateRoomBody, request: Request):
    store.check_ip(client_ip(request))
    await identity(bearer(request))
    now = _now()
    async with _rooms_lock:
        _cleanup_rooms_locked(now)
        if len(_rooms) >= _MAX_ROOMS:
            raise HTTPException(503, "Слишком много активных комнат, попробуй позже")
        code = _generate_code()
        host_token = secrets.token_urlsafe(24)
        room = {
            "code": code,
            "hostToken": host_token,
            "hostId": None,
            "hostOnly": bool(body.hostOnly),
            "film": body.film.model_dump(),
            "state": {
                "playing": False,
                "position": round(float(body.position), 3),
                "updatedAt": now,
                "playbackRate": 1.0,
                "version": 1,
            },
            "participants": {},
            "chat": [],
            "createdAt": now,
            "lastActivity": now,
            "emptySince": now,
        }
        _rooms[code] = room
    return {
        "code": code,
        "hostToken": host_token,
        "hostOnly": room["hostOnly"],
        "film": room["film"],
        "state": room["state"],
        "serverTime": now,
    }


@router.get("/rooms/{code}")
async def get_room(code: str):
    clean = _clean_code(code)
    async with _rooms_lock:
        _cleanup_rooms_locked(_now())
        room = _rooms.get(clean)
        if not room:
            raise HTTPException(404, "Комната не найдена")
        return _snapshot_payload(room)


@router.delete("/rooms/{code}")
async def close_room(code: str, hostToken: str = Query(min_length=1, max_length=128)):
    clean = _clean_code(code)
    async with _rooms_lock:
        room = _rooms.pop(clean, None)
    if not room:
        raise HTTPException(404, "Комната не найдена")
    if not hmac.compare_digest(room["hostToken"], hostToken):
        async with _rooms_lock:
            _rooms[clean] = room
        raise HTTPException(403, "Только создатель комнаты может её закрыть")
    await _broadcast(room, {"type": "room_closed", "code": clean})
    for p in list(room["participants"].values()):
        try:
            await p["ws"].close(code=1000)
        except Exception:
            pass
    return {"ok": True}


@router.websocket("/ws/{code}")
async def party_ws(
    ws: WebSocket,
    code: str,
    clientId: str = Query(default=""),
    name: str = Query(default="Гость"),
    username: str = Query(default=""),
    hostToken: str = Query(default=""),
):
    clean = _clean_code(code)
    cid = secrets.token_urlsafe(12)
    display_name = "Гость"
    clean_user = None

    await ws.accept()
    async with _rooms_lock:
        _cleanup_rooms_locked(_now())
        room = _rooms.get(clean)
        if not room:
            await ws.send_json({"type": "error", "detail": "Комната не найдена"})
            await ws.close(code=4404)
            return

        is_host = bool(hostToken) and hmac.compare_digest(room["hostToken"], hostToken)
        if is_host or (not room["hostOnly"] and room.get("hostId") is None):
            room["hostId"] = cid

        now = _now()
        room["participants"][cid] = {
            "name": display_name,
            "username": clean_user,
            "ws": ws,
            "joinedAt": now,
        }
        room["lastActivity"] = now
        snapshot = _snapshot_payload(room)
        participants = _participants_payload(room)

    await ws.send_json(snapshot)
    await _broadcast(
        room,
        {"type": "participants", "hostId": room.get("hostId"), "participants": participants},
        exclude=cid,
    )

    try:
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            user = await _socket_user(ws, msg)
            display_name = user["name"] if user else "Гость"
            clean_user = user.get("username") if user else None
            event = msg.get("type")
            now = _now()
            async with _rooms_lock:
                participant = room["participants"].get(cid)
                if participant:
                    participant["name"] = display_name
                    participant["username"] = clean_user

            if event == "ping":
                await ws.send_json({
                    "type": "pong",
                    "clientTs": msg.get("clientTs"),
                    "serverTs": now,
                })
                continue

            if event == "sync_request":
                async with _rooms_lock:
                    if clean not in _rooms:
                        break
                    snap = _snapshot_payload(room)
                await ws.send_json(snap)
                continue

            if event == "chat":
                text = str(msg.get("text", "")).strip()[:500]
                if not text:
                    continue
                chat_item = {
                    "id": secrets.token_hex(6),
                    "clientId": cid,
                    "name": display_name,
                    "username": clean_user,
                    "text": text,
                    "at": now,
                }
                await asyncio.to_thread(store.add, "room:" + clean, chat_item, client_ip(ws), user["id"] if user else None, 2)
                async with _rooms_lock:
                    if clean not in _rooms:
                        break
                    room["chat"].append(chat_item)
                    if len(room["chat"]) > _MAX_CHAT:
                        room["chat"] = room["chat"][-_MAX_CHAT:]
                    room["lastActivity"] = now
                await _broadcast(room, {"type": "chat", "message": chat_item})
                continue

            if event in ("play", "pause", "seek", "rate", "change_film"):
                async with _rooms_lock:
                    if clean not in _rooms:
                        break
                    if room["hostOnly"] and room.get("hostId") != cid:
                        await ws.send_json({"type": "error", "detail": "Управление доступно только ведущему"})
                        continue
                    state = room["state"]
                    if event == "play":
                        pos = msg.get("position")
                        state["position"] = round(
                            max(0.0, float(pos)) if pos is not None else _live_position(state, now),
                            3,
                        )
                        state["playing"] = True
                    elif event == "pause":
                        pos = msg.get("position")
                        state["position"] = round(
                            max(0.0, float(pos)) if pos is not None else _live_position(state, now),
                            3,
                        )
                        state["playing"] = False
                    elif event == "seek":
                        pos = msg.get("position")
                        if pos is None:
                            continue
                        state["position"] = round(max(0.0, float(pos)), 3)
                    elif event == "rate":
                        rate = float(msg.get("playbackRate", 1.0))
                        if not (0.25 <= rate <= 3.0):
                            continue
                        state["position"] = _live_position(state, now)
                        state["playbackRate"] = round(rate, 2)
                    elif event == "change_film":
                        raw_film = msg.get("film")
                        if not isinstance(raw_film, dict):
                            continue
                        try:
                            validated = FilmRef(**raw_film)
                        except Exception:
                            continue
                        room["film"] = validated.model_dump()
                        state["position"] = round(max(0.0, float(msg.get("position", 0.0) or 0.0)), 3)
                        state["playing"] = False
                    state["updatedAt"] = now
                    state["version"] = int(state.get("version", 0)) + 1
                    room["lastActivity"] = now
                    update_payload = {
                        "type": "state",
                        "event": event,
                        "by": {"id": cid, "name": display_name, "username": clean_user},
                        "serverTime": now,
                        "film": room["film"],
                        "state": {
                            **state,
                            "computedPosition": _live_position(state, now),
                        },
                    }
                await _broadcast(room, update_payload)
    except HTTPException as exc:
        await ws.send_json({"type": "error", "detail": exc.detail})
        await ws.close(code=4403 if exc.status_code == 403 else 4401 if exc.status_code == 401 else 1013)
    except WebSocketDisconnect:
        pass
    except Exception:
        logging.getLogger("wcinema.chat").exception("Chat connection failed")
        try:
            await ws.send_json({"type": "error", "detail": "Сообщение не сохранено. Попробуй позже."})
            await ws.close(code=1011)
        except RuntimeError:
            pass
    finally:
        async with _rooms_lock:
            existing = _rooms.get(clean)
            if existing and existing["participants"].get(cid, {}).get("ws") is ws:
                existing["participants"].pop(cid, None)
                existing["lastActivity"] = _now()
                if not existing["participants"]:
                    existing["emptySince"] = _now()
                    if existing.get("hostId") == cid:
                        existing["hostId"] = None
                elif existing.get("hostId") == cid:
                    existing["hostId"] = None if existing["hostOnly"] else next(iter(existing["participants"]))
                participants = _participants_payload(existing)
                host_id = existing.get("hostId")
            else:
                existing = None
                participants = []
                host_id = None
        if existing and participants:
            await _broadcast(
                existing,
                {"type": "participants", "hostId": host_id, "participants": participants},
            )


@router.get("/global-chat")
async def get_global_chat():
    async with _global_chat_lock:
        return {"messages": store.visible("global"), "online": len(_global_clients)}


@router.websocket("/global-chat/ws")
async def global_chat_ws(
    ws: WebSocket,
    clientId: str = Query(default=""),
    name: str = Query(default="Гость"),
    username: str = Query(default=""),
):
    cid = secrets.token_urlsafe(12)
    display_name = "Гость"
    clean_user = None

    await ws.accept()
    async with _global_chat_lock:
        _global_clients[cid] = ws
        history = store.visible("global")
        online = len(_global_clients)

    await ws.send_json({"type": "history", "messages": history, "online": online})
    await _broadcast_global({"type": "online", "online": online})

    try:
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            user = await _socket_user(ws, msg)
            display_name = user["name"] if user else "Гость"
            clean_user = user.get("username") if user else None
            event = msg.get("type")
            if event == "ping":
                await ws.send_json({"type": "pong", "serverTs": _now()})
                continue
            if event == "chat":
                text = str(msg.get("text", "")).strip()[:500]
                if not text:
                    continue
                sender = display_name
                sender_user = clean_user
                item = {
                    "id": secrets.token_hex(6),
                    "clientId": cid,
                    "name": sender,
                    "username": sender_user,
                    "text": text,
                    "at": _now(),
                }
                await asyncio.to_thread(store.add, "global", item, client_ip(ws), user["id"] if user else None, 2)
                async with _global_chat_lock:
                    _global_chat.append(item)
                    if len(_global_chat) > _MAX_GLOBAL_CHAT:
                        del _global_chat[:-_MAX_GLOBAL_CHAT]
                await _broadcast_global({"type": "chat", "message": item})
    except HTTPException as exc:
        await ws.send_json({"type": "error", "detail": exc.detail})
        await ws.close(code=4403 if exc.status_code == 403 else 4401 if exc.status_code == 401 else 1013)
    except WebSocketDisconnect:
        pass
    except Exception:
        logging.getLogger("wcinema.chat").exception("Chat connection failed")
        try:
            await ws.send_json({"type": "error", "detail": "Сообщение не сохранено. Попробуй позже."})
            await ws.close(code=1011)
        except RuntimeError:
            pass
    finally:
        async with _global_chat_lock:
            if _global_clients.get(cid) is ws:
                _global_clients.pop(cid, None)
            online = len(_global_clients)
        await _broadcast_global({"type": "online", "online": online})


# === Guest text reviews (no numeric rating; persisted to JSON) ===
_GUEST_REVIEWS_FILE = os.getenv(
    "WC_GUEST_REVIEWS_FILE",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "guest_reviews.json"),
)
_MAX_GUEST_REVIEWS = 200
_guest_reviews_lock = asyncio.Lock()
_review_writer = asyncio.Lock()
_review_ips = {}


def _load_guest_reviews():
    store.import_legacy(_GUEST_REVIEWS_FILE, "reviews")
    return store.visible("reviews", 200)


_guest_reviews = _load_guest_reviews()


class GuestReviewBody(BaseModel):
    film: str = Field(min_length=1, max_length=32)
    body: str = Field(min_length=1, max_length=3000)


@router.get("/reviews")
async def get_guest_reviews(request: Request, film: str = Query(default="", max_length=32)):
    from hashlib import sha256
    from fastapi.responses import Response

    async with _guest_reviews_lock:
        rows = list(reversed(store.visible("reviews", 50, film)))
    if film:
        rows = [r for r in rows if r.get("film") == film]
    body = json.dumps({"reviews": rows[:50]}, ensure_ascii=False).encode("utf-8")
    etag = '"' + sha256(body).hexdigest() + '"'
    headers = {"Cache-Control": "public, max-age=20", "ETag": etag}
    validators = request.headers.get("if-none-match", "").split(",")
    if any(value.strip().removeprefix("W/") in {"*", etag} for value in validators):
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/json", headers=headers)


@router.post("/reviews")
async def add_guest_review(payload: GuestReviewBody, request: Request):
    text = payload.body.strip()
    if not text:
        raise HTTPException(400, "Напиши текст рецензии")
    item = {
        "id": secrets.token_hex(6),
        "film": payload.film.strip(),
        "body": text,
        "rating": None,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "wc_profiles": {"name": "Гость", "username": "guest"},
        "guest": True,
    }
    ip = client_ip(request)
    user = await identity(bearer(request))
    store.check_ip(ip)
    def normalized(body):
        return " ".join(body.casefold().split())

    async with _review_writer:
        async with _guest_reviews_lock:
            now = time.monotonic()
            for addr in [k for k, until in _review_ips.items() if until <= now]:
                del _review_ips[addr]
            if ip in _review_ips or len(_review_ips) >= 4096:
                raise HTTPException(429, "Подожди перед следующей рецензией", headers={"Retry-After": "45"})
            if any(normalized(row.get("body", "")) == normalized(text) for row in _guest_reviews):
                raise HTTPException(409, "Такая рецензия уже есть")
            snapshot = (_guest_reviews + [item])[-_MAX_GUEST_REVIEWS:]
        await asyncio.to_thread(store.add, "reviews", item, ip, user["id"] if user else None, 45)
        async with _guest_reviews_lock:
            _guest_reviews[:] = snapshot
            _review_ips[ip] = now + 45
    await _broadcast_global({"type": "reviews_changed"})
    return {"ok": True, "review": item}


class ModerationBody(BaseModel):
    action: str = Field(max_length=40)
    target: str = Field(min_length=1, max_length=128)
    reason: str = Field(min_length=1, max_length=500)
    body: str | None = Field(default=None, max_length=3000)
    until: float | None = None


@router.get("/admin/data")
async def admin_data(request: Request, response: Response, kind: str = "chat",
                     page: int = Query(default=0, ge=0, le=10000),
                     ip: str = Query(default="", max_length=64), q: str = Query(default="", max_length=160),
                     user_id: int | None = None):
    await require_admin(request)
    response.headers["Cache-Control"] = "private, no-store"
    if kind == "rooms":
        async with _rooms_lock:
            return {"items": [{"code": room["code"], "film": room["film"],
                               "participants": _participants_payload(room), "createdAt": room["createdAt"]}
                              for room in _rooms.values()]}
    return await asyncio.to_thread(store.listing, kind, page, ip, q, user_id)


@router.post("/admin/change")
async def admin_change(body: ModerationBody, request: Request, response: Response):
    admin = await require_admin(request)
    response.headers["Cache-Control"] = "private, no-store"
    after = await asyncio.to_thread(store.change, admin["id"], body.action, body.target,
                                    body.reason, body.body, body.until)
    if body.action == "ip_ban":
        clients = list(_global_clients.values())
        for room in list(_rooms.values()):
            clients.extend(p["ws"] for p in list(room["participants"].values()))
        for ws in clients:
            if client_ip(ws) == body.target:
                try:
                    await ws.close(code=4403)
                except RuntimeError:
                    pass
    if after and after.get("scope") == "reviews":
        await _broadcast_global({"type": "reviews_changed"})
    if after and "scope" in after:
        scope = after["scope"]
        if scope == "global":
            await _broadcast_global({"type": "history", "messages": store.visible("global"), "online": len(_global_clients)})
        elif scope.startswith("room:"):
            room = _rooms.get(scope[5:])
            if room:
                room["chat"] = store.visible(scope)
                await _broadcast(room, {"type": "chat_history", "messages": room["chat"]})
    return {"ok": True}


from avatars import router as avatar_router
router.include_router(avatar_router)


@router.post("/reviews/notify")
async def notify_reviews(request: Request):
    user = await identity(bearer(request))
    if not user:
        raise HTTPException(401, "Войди в аккаунт")
    await asyncio.to_thread(store.notify_limit, user["id"])
    await _broadcast_global({"type": "reviews_changed"})
    return {"ok": True}
