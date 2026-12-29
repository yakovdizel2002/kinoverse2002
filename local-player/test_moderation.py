import asyncio
import io
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image
import httpx

# Import without touching any real user data.
_import_dir = tempfile.TemporaryDirectory()
os.environ.setdefault("WC_MODERATION_DB", _import_dir.name + "/import.sqlite3")
import moderation
import watch_party
import avatars


class ModerationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = moderation.Store(Path(self.tmp.name) / "moderation.sqlite3")
        self.patches = [patch.object(watch_party, "store", self.store), patch.object(avatars, "store", self.store),
                        patch.object(watch_party, "_review_ips", {}), patch.object(watch_party, "_guest_reviews", [])]
        for p in self.patches: p.start()
        app = FastAPI()
        app.include_router(watch_party.router)
        self.client = TestClient(app, client=("203.0.113.7", 1234))

    def tearDown(self):
        self.client.close()
        for p in reversed(self.patches): p.stop()
        self.tmp.cleanup()

    def test_guest_review_immediate_private_ip_and_restore(self):
        response = self.client.post("/api/party/reviews", json={"film": "m550", "body": "Guest review"})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("203.0.113.7", response.text)
        self.assertEqual(self.client.get("/api/party/reviews?film=m550").json()["reviews"][0]["body"], "Guest review")
        row = self.store.listing("reviews")["items"][0]
        self.assertEqual(row["ip"], "203.0.113.7")
        self.assertEqual(moderation.Store(self.store.path).visible("reviews")[0]["body"], "Guest review")
        self.store.change(1, "hide", row["id"], "Spam")
        self.assertEqual(self.client.get("/api/party/reviews").json()["reviews"], [])
        self.store.change(1, "restore", row["id"], "Appeal")
        self.store.change(1, "edit", row["id"], "Cleanup", body="Edited")
        self.assertTrue(self.client.get("/api/party/reviews").json()["reviews"][0]["edited"])
        self.assertIn("Guest review", self.store.listing("audit")["items"][-1]["before_value"])

    def test_existing_vps_etag_cache_survives_publication_and_moderation(self):
        first = self.client.get("/api/party/reviews?film=m550")
        self.assertEqual(first.headers["cache-control"], "public, max-age=20")
        tag = first.headers["etag"]
        unchanged = self.client.get("/api/party/reviews?film=m550", headers={"If-None-Match": "W/" + tag})
        self.assertEqual(unchanged.status_code, 304)
        self.assertEqual(self.client.post("/api/party/reviews", json={"film": "m550", "body": "Visible"}).status_code, 200)
        changed = self.client.get("/api/party/reviews?film=m550", headers={"If-None-Match": tag})
        self.assertEqual(changed.status_code, 200)
        self.assertNotEqual(changed.headers["etag"], tag)
        message = self.store.listing("reviews")["items"][0]
        self.store.change(1, "hide", message["id"], "Moderated")
        hidden = self.client.get("/api/party/reviews?film=m550", headers={"If-None-Match": changed.headers["etag"]})
        self.assertEqual(hidden.status_code, 200)
        self.assertEqual(hidden.json()["reviews"], [])

    def test_guest_and_regular_users_cannot_read_or_change_private_data(self):
        self.assertEqual(self.client.get("/api/party/admin/data").status_code, 403)
        with patch.object(moderation, "identity", AsyncMock(return_value={"id": 2, "isAdmin": False})):
            self.assertEqual(self.client.get("/api/party/admin/data", headers={"Authorization": "Bearer ordinary"}).status_code, 403)
            response = self.client.post("/api/party/admin/change", json={"action": "ip_ban", "target": "203.0.113.7", "reason": "Fake", "until": time.time() + 60})
            self.assertEqual(response.status_code, 403)
        with patch.object(moderation, "identity", AsyncMock(return_value={"id": 1, "isAdmin": True})):
            self.assertEqual(self.client.get("/api/party/admin/data").status_code, 200)

    def test_ip_ban_spoofed_forwarded_header_and_expiry(self):
        self.store.change(1, "ip_ban", "203.0.113.7", "Spam", until=time.time() + 60)
        response = self.client.post("/api/party/reviews", headers={"X-Forwarded-For": "198.51.100.42"}, json={"film": "m550", "body": "Blocked"})
        self.assertEqual(response.status_code, 403)
        self.store.change(1, "ip_unban", "203.0.113.7", "Appeal")
        self.assertEqual(self.client.post("/api/party/reviews", json={"film": "m550", "body": "Allowed"}).status_code, 200)

    def test_guest_websocket_names_cannot_impersonate_accounts(self):
        with self.client.websocket_connect("/api/party/global-chat/ws?name=Admin&username=owner") as ws:
            self.assertEqual(ws.receive_json()["type"], "history")
            self.assertEqual(ws.receive_json()["type"], "online")
            ws.send_json({"type": "chat", "text": "Hello", "name": "Admin", "username": "owner"})
            message = ws.receive_json()["message"]
            self.assertEqual(message["name"], "Гость")
            self.assertIsNone(message["username"])
            self.assertNotIn("ip", message)
            self.assertEqual(self.store.listing("chat")["items"][0]["ip"], "203.0.113.7")

    def test_signed_socket_and_revoked_session(self):
        with patch.object(watch_party, "identity", AsyncMock(return_value={"id": 3, "name": "Verified", "username": "actual"})) as verify:
            with self.client.websocket_connect("/api/party/global-chat/ws") as ws:
                ws.receive_json(); ws.receive_json()
                ws.send_json({"type": "chat", "sessionToken": "test-token", "text": "Verified"})
                self.assertEqual(ws.receive_json()["message"]["username"], "actual")
                verify.side_effect = HTTPException(403, "Banned")
                ws.send_json({"type": "ping"})
                self.assertEqual(ws.receive_json()["type"], "error")
        self.assertEqual(self.store.listing("chat")["items"][0]["user_id"], 3)

    def test_legacy_import_idempotent_and_no_invented_ip(self):
        path = Path(self.tmp.name) / "chat.json"
        path.write_text(json.dumps([{"id": "legacy", "text": "Old", "ip": "private-value", "sessionToken": "private-token"}]))
        self.store.import_legacy(path, "global"); self.store.import_legacy(path, "global")
        self.assertEqual(len(self.store.visible("global")), 1)
        public = self.store.visible("global")[0]
        self.assertNotIn("ip", public); self.assertNotIn("sessionToken", public)
        self.assertIsNone(self.store.listing("chat")["items"][0]["ip"])

    def test_avatar_rejects_large_and_non_images_and_removes_metadata(self):
        with patch.object(avatars, "identity", AsyncMock(return_value={"id": 4})):
            large = self.client.post("/api/party/avatar", content=b"x" * (2 * 1024 * 1024 + 1))
            self.assertEqual(large.status_code, 413)
            self.assertEqual(self.client.post("/api/party/avatar", content=b"<svg onload='bad' />").status_code, 415)
        self.assertEqual(self.client.post("/api/party/avatar", content=b"image").status_code, 401)
        image = Image.new("RGB", (900, 600), "blue"); raw = io.BytesIO(); image.save(raw, "JPEG", exif=b"Exif\x00\x00private")
        encoded = avatars.encode_avatar(raw.getvalue())
        with Image.open(io.BytesIO(encoded)) as clean:
            self.assertEqual(clean.size, (512, 512)); self.assertFalse(clean.getexif())
        self.assertLess(len(encoded), 256 * 1024)

    def test_avatar_upload_updates_profile_and_serves_only_reencoded_file(self):
        raw = io.BytesIO()
        Image.new("RGB", (800, 600), "green").save(raw, "PNG")
        original_client = httpx.AsyncClient
        captured = []
        def upstream(request):
            data = json.loads(request.content)
            captured.append(data)
            self.assertEqual(request.headers["authorization"], "Bearer valid-test-token")
            return httpx.Response(200, json={"me": {"id": 8, "photo": data["photo"]}})
        def client_factory(**kwargs):
            return original_client(transport=httpx.MockTransport(upstream), **kwargs)
        with patch.object(avatars, "identity", AsyncMock(return_value={"id": 8})), patch.object(avatars.httpx, "AsyncClient", client_factory):
            response = self.client.post("/api/party/avatar", content=raw.getvalue(), headers={"Authorization": "Bearer valid-test-token"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue(response.json()["me"]["photo"].startswith("/player-api/api/party/avatar/8.webp?v="))
            second = self.client.post("/api/party/avatar", content=raw.getvalue(), headers={"Authorization": "Bearer valid-test-token"})
            self.assertEqual(second.status_code, 429)
        response = self.client.get("/api/party/avatar/8.webp")
        self.assertEqual(response.headers["content-type"], "image/webp")
        with Image.open(io.BytesIO(response.content)) as image:
            self.assertEqual(image.size, (512, 512))
        self.assertEqual(len(captured), 1)


if __name__ == "__main__": unittest.main()
