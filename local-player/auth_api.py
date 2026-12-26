"""WCinema authentication, profiles, ratings, and Telegram account linking (SQLite)."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from urllib.parse import parse_qsl

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/auth", tags=["auth"])

_DB_PATH = os.getenv(
    "WC_AUTH_DB",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "auth.db"),
)
_SESSION_COOKIE = "wc_session"
_SESSION_TTL = 30 * 24 * 3600
_TG_BOT_ID = os.getenv("TELEGRAM_BOT_ID", "9142374738").strip()
_TG_PUBLIC_KEY_HEX = os.getenv(
    "TELEGRAM_PUBLIC_KEY_HEX",
    "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d",
).strip()
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_USERNAME_RE = re.compile(r"^[a-zA-Z0-9_]{3,32}$")
_PHOTO_RE = re.compile(
    r"^https://(?:[\w-]+\.)*(?:t\.me|telegram\.org|telegram-cdn\.org)/",
    re.IGNORECASE,
)

_db_lock = threading.Lock()
_initialized = False


def _now_iso():
    return datetime.now(timezone.utc).isoformat()


def _connect():
    conn = sqlite3.connect(_DB_PATH, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    global _initialized
    if _initialized:
        return
    with _db_lock:
        if _initialized:
            return
        os.makedirs(os.path.dirname(_DB_PATH) or ".", exist_ok=True)
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email TEXT UNIQUE,
                    password_hash TEXT,
                    name TEXT NOT NULL,
                    username TEXT UNIQUE,
                    photo TEXT,
                    telegram_id INTEGER UNIQUE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS user_ratings (
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    film TEXT NOT NULL,
                    rating INTEGER CHECK(rating IS NULL OR (rating >= 1 AND rating <= 10)),
                    body TEXT,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (user_id, film)
                );
                """
            )
            _initialized = True
        finally:
            conn.close()


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return base64.b64encode(salt).decode("ascii") + "$" + base64.b64encode(dk).decode("ascii")


def _verify_password(password: str, stored: str | None) -> bool:
    if not stored or "$" not in stored:
        return False
    salt_b64, dk_b64 = stored.split("$", 1)
    try:
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
    except Exception:
        return False
    actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return hmac.compare_digest(actual, expected)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _create_session(conn: sqlite3.Connection, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    expires_at = int(time.time()) + _SESSION_TTL
    conn.execute("DELETE FROM sessions WHERE expires_at < ?", (int(time.time()),))
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
        (_hash_token(token), user_id, expires_at),
    )
    return token


def _set_session_cookie(response: Response, token: str, request: Request):
    is_https = (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    response.set_cookie(
        key=_SESSION_COOKIE,
        value=token,
        max_age=_SESSION_TTL,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )


def _clear_session_cookie(response: Response):
    response.delete_cookie(key=_SESSION_COOKIE, path="/")


def _clean_photo(photo_url: str | None) -> str | None:
    if not photo_url or not isinstance(photo_url, str):
        return None
    return photo_url if _PHOTO_RE.match(photo_url) else None


def _normalize_username(value: str | None) -> str:
    if not value:
        return ""
    return value.strip().lstrip("@").lower()


def _pick_unique_username(conn: sqlite3.Connection, desired: str | None, exclude_user_id: int | None = None) -> str | None:
    base = _normalize_username(desired)
    if not base or not _USERNAME_RE.match(base):
        return None
    candidate = base
    for i in range(100):
        row = conn.execute(
            "SELECT id FROM users WHERE LOWER(username) = LOWER(?)",
            (candidate,),
        ).fetchone()
        if not row or (exclude_user_id is not None and row["id"] == exclude_user_id):
            return candidate
        suffix = f"_{i + 1}"
        candidate = base[: 32 - len(suffix)] + suffix
    return None


def _public_user(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "username": row["username"],
        "photo": row["photo"],
        "email": row["email"],
        "telegramLinked": bool(row["telegram_id"]),
        "telegramId": row["telegram_id"],
    }


def _user_ratings(conn: sqlite3.Connection, user_id: int) -> dict:
    rows = conn.execute(
        "SELECT film, rating, body, updated_at FROM user_ratings WHERE user_id = ?",
        (user_id,),
    ).fetchall()
    result = {}
    for row in rows:
        item = {"updatedAt": row["updated_at"]}
        if row["rating"] is not None:
            item["rating"] = row["rating"]
        if row["body"] is not None:
            item["review"] = row["body"]
        result[row["film"]] = item
    return result


def _get_session_user(conn: sqlite3.Connection, request: Request) -> sqlite3.Row | None:
    token = request.cookies.get(_SESSION_COOKIE)
    if not token:
        return None
    row = conn.execute(
        """
        SELECT u.* FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?
        """,
        (_hash_token(token), int(time.time())),
    ).fetchone()
    return row


def _verify_init_data(raw: str) -> dict:
    if not raw or not isinstance(raw, str):
        raise HTTPException(401, "Отсутствуют данные Telegram Mini App")
    pairs = parse_qsl(raw, keep_blank_values=True)
    keys = [k for k, _ in pairs]
    if len(set(keys)) != len(keys):
        raise HTTPException(401, "Некорректные данные Telegram")
    data = dict(pairs)
    try:
        auth_date = int(data.get("auth_date", "0"))
    except ValueError as exc:
        raise HTTPException(401, "Некорректная дата Telegram") from exc
    age = time.time() - auth_date
    if age < -30 or age > 3600:
        raise HTTPException(401, "Сессия Telegram устарела. Открой приложение заново.")

    sig_b64 = data.get("signature", "")
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    verified = False

    if sig_b64:
        try:
            from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
            padded = sig_b64.replace("-", "+").replace("_", "/")
            padded += "=" * ((4 - len(padded) % 4) % 4)
            sig_bytes = base64.b64decode(padded)
            filtered = sorted((k, v) for k, v in pairs if k not in ("signature", "hash"))
            message = (
                f"{_TG_BOT_ID}:WebAppData\n"
                + "\n".join(f"{k}={v}" for k, v in filtered)
            ).encode("utf-8")
            pub = Ed25519PublicKey.from_public_bytes(bytes.fromhex(_TG_PUBLIC_KEY_HEX))
            pub.verify(sig_bytes, message)
            verified = True
        except Exception:
            verified = False

    if not verified and bot_token and data.get("hash"):
        filtered = sorted((k, v) for k, v in pairs if k != "hash")
        check_string = "\n".join(f"{k}={v}" for k, v in filtered).encode("utf-8")
        secret_key = hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()
        expected = hmac.new(secret_key, check_string, hashlib.sha256).hexdigest()
        verified = hmac.compare_digest(expected, data["hash"])

    if not verified:
        raise HTTPException(401, "Не удалось проверить подпись Telegram")

    try:
        u = json.loads(data.get("user", "{}"))
    except ValueError as exc:
        raise HTTPException(401, "Некорректный профиль Telegram") from exc
    if not isinstance(u.get("id"), int) or not u.get("first_name") or u.get("is_bot"):
        raise HTTPException(401, "Некорректный профиль Telegram")
    name = " ".join(part for part in (u.get("first_name"), u.get("last_name")) if part).strip()
    return {
        "id": u["id"],
        "name": name,
        "username": u.get("username") or None,
        "photo": _clean_photo(u.get("photo_url")),
    }


def _verify_widget_data(widget: dict) -> dict:
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    if not bot_token:
        raise HTTPException(
            503,
            "Для входа через Telegram в браузере нужно добавить TELEGRAM_BOT_TOKEN на сервере.",
        )
    if not isinstance(widget, dict) or not widget.get("hash"):
        raise HTTPException(401, "Некорректные данные Telegram Login")
    try:
        auth_date = int(widget.get("auth_date", 0))
    except (ValueError, TypeError) as exc:
        raise HTTPException(401, "Некорректная дата Telegram Login") from exc
    age = time.time() - auth_date
    if age < -30 or age > 3600:
        raise HTTPException(401, "Подпись Telegram устарела. Попробуй снова.")

    allowed_keys = {"id", "first_name", "last_name", "username", "photo_url", "auth_date"}
    filtered = sorted(
        (k, str(v))
        for k, v in widget.items()
        if k in allowed_keys and v is not None and str(v) != ""
    )
    check_string = "\n".join(f"{k}={v}" for k, v in filtered).encode("utf-8")
    secret_key = hashlib.sha256(bot_token.encode("utf-8")).digest()
    expected = hmac.new(secret_key, check_string, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, str(widget["hash"])):
        raise HTTPException(401, "Неверная подпись Telegram Login")

    try:
        tg_id = int(widget.get("id"))
    except (ValueError, TypeError) as exc:
        raise HTTPException(401, "Некорректный ID Telegram") from exc
    first_name = str(widget.get("first_name", "")).strip()
    if not first_name:
        raise HTTPException(401, "Некорректный профиль Telegram")
    last_name = str(widget.get("last_name", "")).strip()
    name = " ".join(p for p in (first_name, last_name) if p).strip()
    return {
        "id": tg_id,
        "name": name,
        "username": str(widget.get("username", "")).strip() or None,
        "photo": _clean_photo(widget.get("photo_url")),
    }


def _extract_tg_profile(payload: dict) -> dict:
    if payload.get("initData"):
        return _verify_init_data(payload["initData"])
    if payload.get("widgetData"):
        return _verify_widget_data(payload["widgetData"])
    raise HTTPException(400, "Нет данных Telegram для проверки")


class RegisterBody(BaseModel):
    email: str = Field(min_length=5, max_length=160)
    username: str = Field(min_length=3, max_length=34)
    password: str = Field(min_length=6, max_length=128)
    name: str = Field(default="", max_length=80)


class LoginBody(BaseModel):
    login: str = Field(min_length=2, max_length=160)
    password: str = Field(min_length=1, max_length=128)


class RateBody(BaseModel):
    film: str = Field(min_length=1, max_length=32)
    rating: int | None = Field(default=None, ge=0, le=10)
    body: str | None = Field(default=None, max_length=3000)


@router.get("/me")
def me(request: Request):
    init_db()
    conn = _connect()
    try:
        user = _get_session_user(conn, request)
        has_bot = bool(os.getenv("TELEGRAM_BOT_TOKEN", "").strip())
        if not user:
            return {"user": None, "ratings": {}, "hasTelegramWidget": has_bot}
        return {
            "user": _public_user(user),
            "ratings": _user_ratings(conn, user["id"]),
            "hasTelegramWidget": has_bot,
        }
    finally:
        conn.close()


@router.post("/register")
def register(body: RegisterBody, request: Request, response: Response):
    init_db()
    email = body.email.strip().lower()
    if not _EMAIL_RE.match(email):
        raise HTTPException(400, "Укажи корректный email")
    username = _normalize_username(body.username)
    if not _USERNAME_RE.match(username):
        raise HTTPException(
            400,
            "Логин должен быть от 3 до 32 символов: латинские буквы, цифры или _",
        )
    display_name = body.name.strip() or username
    pw_hash = _hash_password(body.password)
    now = _now_iso()

    conn = _connect()
    try:
        if conn.execute("SELECT 1 FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            raise HTTPException(409, "Аккаунт с таким email уже существует")
        if conn.execute("SELECT 1 FROM users WHERE LOWER(username) = ?", (username,)).fetchone():
            raise HTTPException(409, "Этот @логин уже занят")
        cur = conn.execute(
            """
            INSERT INTO users (email, password_hash, name, username, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (email, pw_hash, display_name, username, now, now),
        )
        user_id = cur.lastrowid
        token = _create_session(conn, user_id)
        _set_session_cookie(response, token, request)
        user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return {"user": _public_user(user), "ratings": {}}
    finally:
        conn.close()


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response):
    init_db()
    identifier = body.login.strip().lstrip("@").lower()
    conn = _connect()
    try:
        if "@" in body.login and "." in body.login.split("@")[-1]:
            user = conn.execute(
                "SELECT * FROM users WHERE LOWER(email) = ?",
                (body.login.strip().lower(),),
            ).fetchone()
        else:
            user = conn.execute(
                "SELECT * FROM users WHERE LOWER(username) = ?",
                (identifier,),
            ).fetchone()
        if not user or not _verify_password(body.password, user["password_hash"]):
            raise HTTPException(401, "Неверный логин или пароль")
        token = _create_session(conn, user["id"])
        _set_session_cookie(response, token, request)
        return {
            "user": _public_user(user),
            "ratings": _user_ratings(conn, user["id"]),
        }
    finally:
        conn.close()


@router.post("/logout")
def logout(request: Request, response: Response):
    init_db()
    token = request.cookies.get(_SESSION_COOKIE)
    if token:
        conn = _connect()
        try:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(token),))
        finally:
            conn.close()
    _clear_session_cookie(response)
    return {"ok": True}


@router.post("/telegram")
async def telegram_login(request: Request, response: Response):
    init_db()
    payload = await request.json()
    tg = _extract_tg_profile(payload)
    now = _now_iso()

    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            user = conn.execute(
                "SELECT * FROM users WHERE telegram_id = ?",
                (tg["id"],),
            ).fetchone()
            if user:
                username = _pick_unique_username(conn, tg["username"], user["id"]) or user["username"]
                conn.execute(
                    """
                    UPDATE users
                    SET name = ?, username = ?, photo = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (tg["name"], username, tg["photo"], now, user["id"]),
                )
                user_id = user["id"]
            else:
                username = _pick_unique_username(conn, tg["username"])
                cur = conn.execute(
                    """
                    INSERT INTO users (name, username, photo, telegram_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (tg["name"], username, tg["photo"], tg["id"], now, now),
                )
                user_id = cur.lastrowid
            token = _create_session(conn, user_id)
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
        _set_session_cookie(response, token, request)
        user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return {
            "user": _public_user(user),
            "ratings": _user_ratings(conn, user_id),
        }
    finally:
        conn.close()


@router.post("/link-telegram")
async def link_telegram(request: Request):
    """Link current account to Telegram: profile becomes TG, all ratings stay."""
    init_db()
    payload = await request.json()
    tg = _extract_tg_profile(payload)
    now = _now_iso()

    conn = _connect()
    try:
        current = _get_session_user(conn, request)
        if not current:
            raise HTTPException(401, "Сначала войди в аккаунт")
        current_id = current["id"]

        conn.execute("BEGIN IMMEDIATE")
        try:
            other = conn.execute(
                "SELECT * FROM users WHERE telegram_id = ? AND id != ?",
                (tg["id"], current_id),
            ).fetchone()
            if other:
                # Merge ratings from existing Telegram-only row without overwriting current user's ratings.
                conn.execute(
                    """
                    INSERT OR IGNORE INTO user_ratings (user_id, film, rating, body, updated_at)
                    SELECT ?, film, rating, body, updated_at
                    FROM user_ratings WHERE user_id = ?
                    """,
                    (current_id, other["id"]),
                )
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (other["id"],))
                conn.execute("DELETE FROM users WHERE id = ?", (other["id"],))

            new_username = _pick_unique_username(conn, tg["username"], current_id)
            if new_username is None:
                new_username = current["username"]
            conn.execute(
                """
                UPDATE users
                SET telegram_id = ?, name = ?, username = ?, photo = ?, updated_at = ?
                WHERE id = ?
                """,
                (tg["id"], tg["name"], new_username, tg["photo"], now, current_id),
            )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

        updated = conn.execute("SELECT * FROM users WHERE id = ?", (current_id,)).fetchone()
        return {
            "user": _public_user(updated),
            "ratings": _user_ratings(conn, current_id),
        }
    finally:
        conn.close()


@router.get("/ratings")
def get_ratings(request: Request):
    init_db()
    conn = _connect()
    try:
        user = _get_session_user(conn, request)
        if not user:
            raise HTTPException(401, "Необходим вход")
        return {"ratings": _user_ratings(conn, user["id"])}
    finally:
        conn.close()


@router.post("/rate")
def save_rating(body: RateBody, request: Request):
    init_db()
    if not re.match(r"^[mt]?[0-9]{1,12}$", body.film):
        raise HTTPException(400, "Некорректный ID фильма")
    conn = _connect()
    try:
        user = _get_session_user(conn, request)
        if not user:
            raise HTTPException(401, "Необходим вход")
        now = _now_iso()
        existing = conn.execute(
            "SELECT rating, body FROM user_ratings WHERE user_id = ? AND film = ?",
            (user["id"], body.film),
        ).fetchone()
        new_rating = existing["rating"] if existing else None
        if body.rating is not None:
            new_rating = body.rating if body.rating > 0 else None
        new_body = existing["body"] if existing else None
        if body.body is not None:
            trimmed = body.body.strip()
            new_body = trimmed if trimmed else None

        if new_rating is None and new_body is None:
            conn.execute(
                "DELETE FROM user_ratings WHERE user_id = ? AND film = ?",
                (user["id"], body.film),
            )
        else:
            conn.execute(
                """
                INSERT INTO user_ratings (user_id, film, rating, body, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id, film) DO UPDATE SET
                    rating = excluded.rating,
                    body = excluded.body,
                    updated_at = excluded.updated_at
                """,
                (user["id"], body.film, new_rating, new_body, now),
            )
        return {"ok": True, "ratings": _user_ratings(conn, user["id"])}
    finally:
        conn.close()


@router.delete("/rate")
def delete_rating(request: Request, film: str = Query(min_length=1, max_length=32)):
    init_db()
    conn = _connect()
    try:
        user = _get_session_user(conn, request)
        if not user:
            raise HTTPException(401, "Необходим вход")
        conn.execute(
            "DELETE FROM user_ratings WHERE user_id = ? AND film = ?",
            (user["id"], film),
        )
        return {"ok": True, "ratings": _user_ratings(conn, user["id"])}
    finally:
        conn.close()
