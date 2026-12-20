"""WCinema Watch Party: real-time room state, WebSocket sync, and chat."""
import asyncio
import hmac
import secrets
import time
from typing import Any

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/party", tags=["party"])

_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_ROOM_TTL = 6 * 3600
_EMPTY_ROOM_TTL = 30 * 60
_MAX_ROOMS = 500
_MAX_CHAT = 50

_rooms: dict[str, dict[str, Any]] = {}
_rooms_lock = asyncio.Lock()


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
    dead = []
    for cid, p in list(room["participants"].items()):
        if cid == exclude:
            continue
        ws: WebSocket = p["ws"]
        try:
            await ws.send_json(message)
        except Exception:
            dead.append(cid)
    for cid in dead:
        room["participants"].pop(cid, None)


class FilmRef(BaseModel):
    id: str = Field(min_length=1, max_length=32)
    title: str = Field(min_length=1, max_length=150)
    original: str = Field(default="", max_length=150)
    year: int = Field(default=0, ge=0, le=2100)
    serial: bool = False
    season: int = Field(default=0, ge=0, le=50)
    episode: int = Field(default=0, ge=0, le=200)
    translation: str = Field(default="", max_length=32)


class CreateRoomBody(BaseModel):
    film: FilmRef
    hostOnly: bool = False
    position: float = Field(default=0.0, ge=0.0, le=86400.0)


@router.post("/rooms")
async def create_room(body: CreateRoomBody):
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
    cid = (clientId or secrets.token_urlsafe(8))[:48]
    display_name = (name.strip() or "Гость")[:64]
    clean_user = username.strip().lstrip("@")[:32] or None

    await ws.accept()
    async with _rooms_lock:
        _cleanup_rooms_locked(_now())
        room = _rooms.get(clean)
        if not room:
            await ws.send_json({"type": "error", "detail": "Комната не найдена"})
            await ws.close(code=4404)
            return

        is_host = bool(hostToken) and hmac.compare_digest(room["hostToken"], hostToken)
        if is_host or room.get("hostId") is None:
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
            event = msg.get("type")
            now = _now()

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
    except WebSocketDisconnect:
        pass
    except Exception:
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
                    existing["hostId"] = next(iter(existing["participants"]))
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
