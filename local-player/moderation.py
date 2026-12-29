"""Private moderation store. Never serialize database rows to public clients."""
import ipaddress
from contextlib import contextmanager
import json
import logging
import os
import sqlite3
import time
from pathlib import Path

import httpx
from fastapi import HTTPException

log = logging.getLogger("wcinema.moderation")
FUNCTIONS_URL = os.getenv("WC_FUNCTIONS_URL", "https://syxsczmizpmmafcbxhzu.supabase.co/functions/v1").rstrip("/")


def client_ip(connection):
    # Uvicorn alone interprets forwarded headers from explicitly trusted proxies.
    # Never read user-supplied X-Forwarded-For here.
    try:
        return str(ipaddress.ip_address(connection.client.host))
    except (ValueError, AttributeError):
        return None


async def identity(token):
    if not token:
        return None
    if not isinstance(token, str) or len(token) > 512:
        raise HTTPException(401, "Некорректная сессия")
    try:
        async with httpx.AsyncClient(timeout=8, trust_env=True) as client:
            response = await client.post(FUNCTIONS_URL + "/wc-community", json={"action": "chat_identity"},
                                         headers={"Authorization": "Bearer " + token})
        if response.status_code in (401, 403):
            raise HTTPException(response.status_code, "Сессия недействительна или аккаунт заблокирован")
        response.raise_for_status()
        result = response.json()
        user = result.get("me")
        if not isinstance(user, dict) or not isinstance(user.get("id"), int):
            raise ValueError("Invalid identity response")
        return user
    except HTTPException:
        raise
    except Exception as exc:
        log.warning("Identity service unavailable (%s)", type(exc).__name__)
        raise HTTPException(503, "Сервис входа временно недоступен") from exc


def bearer(request):
    value = request.headers.get("authorization", "")
    return value[7:] if value.startswith("Bearer ") else ""


async def require_admin(request):
    user = await identity(bearer(request))
    if not user or user.get("isAdmin") is not True:
        raise HTTPException(403, "Доступ только для назначенных администраторов")
    return user


class Store:
    def __init__(self, path=None):
        self.path = str(path or os.getenv("WC_MODERATION_DB") or
                        Path.home() / ".local/share/wcinema/moderation.sqlite3")
        self.ready = False

    @contextmanager
    def connect(self):
        if not self.ready:
            parent = Path(self.path).parent
            parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode=WAL")
        if not self.ready:
            db.executescript("""
              CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY, scope TEXT NOT NULL, payload TEXT NOT NULL,
                ip TEXT, user_id INTEGER, created_at REAL NOT NULL,
                hidden INTEGER NOT NULL DEFAULT 0, edited INTEGER NOT NULL DEFAULT 0
              );
              CREATE INDEX IF NOT EXISTS messages_scope_time ON messages(scope,created_at DESC);
              CREATE INDEX IF NOT EXISTS messages_ip_time ON messages(ip,created_at DESC);
              CREATE TABLE IF NOT EXISTS audit (
                id INTEGER PRIMARY KEY, actor INTEGER, action TEXT NOT NULL, target TEXT NOT NULL,
                before_value TEXT, after_value TEXT, reason TEXT NOT NULL, created_at REAL NOT NULL
              );
              CREATE TABLE IF NOT EXISTS ip_bans (
                ip TEXT PRIMARY KEY, until REAL NOT NULL, reason TEXT NOT NULL
              );
              CREATE TABLE IF NOT EXISTS imports (name TEXT PRIMARY KEY);
              CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, until REAL NOT NULL);
            """)
            os.chmod(self.path, 0o600)
            self.ready = True
        try:
            with db:
                yield db
        finally:
            db.close()

    def import_legacy(self, path, scope):
        path = Path(path)
        if not path.is_file():
            return
        with self.connect() as db:
            marker = str(path.resolve())
            if db.execute("SELECT 1 FROM imports WHERE name=?", (marker,)).fetchone():
                return
            try:
                rows = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(rows, list):
                    raise ValueError("Expected array")
                for row in rows:
                    if not isinstance(row, dict) or not row.get("id"):
                        raise ValueError("Invalid legacy row")
                    # Old files have no verifiable author or IP. Do not invent either.
                    db.execute("INSERT OR IGNORE INTO messages(id,scope,payload,created_at) VALUES(?,?,?,?)",
                               (str(row["id"]), scope, json.dumps(row, ensure_ascii=False), float(row.get("at") or time.time())))
                db.execute("INSERT INTO imports VALUES(?)", (marker,))
            except Exception:
                log.exception("Legacy chat import failed for %s", path.name)
                raise

    def check_ip(self, ip):
        if not ip:
            return
        with self.connect() as db:
            row = db.execute("SELECT until FROM ip_bans WHERE ip=?", (ip,)).fetchone()
            if row and row["until"] > time.time():
                raise HTTPException(403, "Публикация с этого IP временно заблокирована")

    def notify_limit(self, user_id):
        now = time.time()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            key = "notify:" + str(user_id)
            row = db.execute("SELECT until FROM rate_limits WHERE key=?", (key,)).fetchone()
            if row and row["until"] > now:
                raise HTTPException(429, "Повторное уведомление")
            db.execute("DELETE FROM rate_limits WHERE until<=?", (now,))
            db.execute("INSERT OR REPLACE INTO rate_limits VALUES(?,?)", (key, now + 2))

    def avatar_limit(self, user_id):
        now = time.time()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            key = "avatar:" + str(user_id)
            row = db.execute("SELECT until FROM rate_limits WHERE key=?", (key,)).fetchone()
            if row and row["until"] > now:
                raise HTTPException(429, "Менять аватар можно раз в минуту")
            db.execute("DELETE FROM rate_limits WHERE until<=?", (now,))
            db.execute("INSERT OR REPLACE INTO rate_limits VALUES(?,?)", (key, now + 60))

    def add(self, scope, item, ip=None, user_id=None, cooldown=0):
        now = time.time()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            ban = db.execute("SELECT until FROM ip_bans WHERE ip=?", (ip,)).fetchone()
            if ban and ban["until"] > now:
                raise HTTPException(403, "Публикация с этого IP временно заблокирована")
            if cooldown and ip:
                key = ("reviews:" if scope == "reviews" else "chat:") + ip
                limit = db.execute("SELECT until FROM rate_limits WHERE key=?", (key,)).fetchone()
                if limit and limit["until"] > now:
                    raise HTTPException(429, "Подожди перед следующим сообщением", headers={"Retry-After": str(cooldown)})
                db.execute("DELETE FROM rate_limits WHERE until<=?", (now,))
                db.execute("INSERT OR REPLACE INTO rate_limits VALUES(?,?)", (key, now + cooldown))
            db.execute("INSERT INTO messages(id,scope,payload,ip,user_id,created_at) VALUES(?,?,?,?,?,?)",
                       (item["id"], scope, json.dumps(item, ensure_ascii=False), ip, user_id, now))

    @staticmethod
    def public(row):
        item = json.loads(row["payload"])
        # Whitelist fields, including on import. IP/credentials never enter public payloads.
        keys = ("id", "clientId", "name", "username", "text", "at", "film", "body", "rating", "updated_at", "wc_profiles", "guest")
        result = {k: item[k] for k in keys if k in item}
        if isinstance(result.get("wc_profiles"), dict):
            result["wc_profiles"] = {k: result["wc_profiles"][k] for k in ("name", "username", "photo") if k in result["wc_profiles"]}
        if row["edited"]:
            result["edited"] = True
        return result

    def visible(self, scope, limit=50, film=""):
        with self.connect() as db:
            args = [scope]
            sql = "SELECT * FROM messages WHERE scope=? AND hidden=0"
            if film:
                sql += " AND json_extract(payload,'$.film')=?"
                args.append(film)
            sql += " ORDER BY created_at DESC,id DESC LIMIT ?"
            args.append(limit)
            return [self.public(row) for row in reversed(db.execute(sql, args).fetchall())]

    def listing(self, kind, page=0, ip="", q="", user_id=None):
        with self.connect() as db:
            if kind == "audit":
                return {"items": [dict(r) for r in db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 50 OFFSET ?", (page * 50,))]}
            if kind == "bans":
                return {"items": [dict(r) for r in db.execute("SELECT * FROM ip_bans WHERE until>? ORDER BY until DESC LIMIT 50 OFFSET ?", (time.time(), page * 50))]}
            clauses, args = [], []
            if kind == "chat": clauses.append("scope!='reviews'")
            elif kind == "reviews": clauses.append("scope='reviews'")
            else: raise HTTPException(400, "Неизвестный раздел")
            if ip:
                clauses.append("ip=?"); args.append(ip)
            if user_id is not None:
                clauses.append("user_id=?"); args.append(user_id)
            if q:
                clauses.append("instr(lower(payload),lower(?))>0"); args.append(q)
            where = " AND ".join(clauses)
            total = db.execute("SELECT count(*) FROM messages WHERE " + where, args).fetchone()[0]
            rows = db.execute("SELECT * FROM messages WHERE " + where + " ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET ?", args + [page * 50]).fetchall()
            return {"items": [{**dict(r), "payload": json.loads(r["payload"])} for r in rows], "total": total}

    def change(self, actor, action, target, reason, body=None, until=None):
        reason = reason.strip()
        if not reason or len(reason) > 500:
            raise HTTPException(400, "Укажи причину до 500 символов")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if action in ("ip_ban", "ip_unban"):
                try: target = str(ipaddress.ip_address(target))
                except ValueError as exc: raise HTTPException(400, "Некорректный IP") from exc
                row = db.execute("SELECT * FROM ip_bans WHERE ip=?", (target,)).fetchone()
                before = dict(row) if row else None
                if action == "ip_ban":
                    if not isinstance(until, (int, float)) or not time.time() < until <= time.time() + 366 * 86400:
                        raise HTTPException(400, "Срок блокировки от текущего момента до года")
                    db.execute("INSERT OR REPLACE INTO ip_bans VALUES(?,?,?)", (target, until, reason))
                    after = {"ip": target, "until": until, "reason": reason}
                else:
                    db.execute("DELETE FROM ip_bans WHERE ip=?", (target,)); after = None
            elif action in ("hide", "restore", "edit"):
                row = db.execute("SELECT * FROM messages WHERE id=?", (target,)).fetchone()
                if not row: raise HTTPException(404, "Сообщение не найдено")
                before = dict(row)
                if action == "edit":
                    if not isinstance(body, str) or not 1 <= len(body.strip()) <= (3000 if row["scope"] == "reviews" else 500):
                        raise HTTPException(400, "Некорректная длина текста")
                    payload = json.loads(row["payload"])
                    payload["body" if row["scope"] == "reviews" else "text"] = body.strip()
                    db.execute("UPDATE messages SET payload=?,edited=1 WHERE id=?", (json.dumps(payload, ensure_ascii=False), target))
                else:
                    db.execute("UPDATE messages SET hidden=? WHERE id=?", (int(action == "hide"), target))
                after = dict(db.execute("SELECT * FROM messages WHERE id=?", (target,)).fetchone())
            else: raise HTTPException(400, "Неизвестное действие")
            db.execute("INSERT INTO audit(actor,action,target,before_value,after_value,reason,created_at) VALUES(?,?,?,?,?,?,?)",
                       (actor, action, target, json.dumps(before, ensure_ascii=False), json.dumps(after, ensure_ascii=False), reason, time.time()))
            return after


store = Store()
