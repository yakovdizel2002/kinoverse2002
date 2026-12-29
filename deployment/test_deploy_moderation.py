import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("deploy", Path(__file__).with_name("deploy-moderation.py"))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class DeploymentTests(unittest.TestCase):
    def test_atomic_replacement_and_readiness_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "source.py"
            deploy.install_bytes(target, b"previous")
            deploy.install_bytes(target, b"updated")
            self.assertEqual(target.read_bytes(), b"updated")
            self.assertEqual(list(Path(tmp).glob(".wcinema-admin-*")), [])
        with patch.object(deploy, "http", side_effect=[OSError("starting"), (200, b"ready")]), patch.object(deploy.time, "sleep"):
            self.assertEqual(deploy.wait_http(3000), b"ready")

    def test_copy_budget_keeps_all_public_assets_and_excludes_runtime_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "public/out").mkdir(parents=True)
            (root / "public/out/artwork.db").write_bytes(b"asset")
            (root / "auth.db").write_bytes(b"private")
            (root / ".next").mkdir(); (root / ".next/output").write_bytes(b"build")
            self.assertEqual(deploy.release_size(root), 5)
            self.assertEqual(deploy.ignore_release(root / "public", ["out"]), [])

    def test_sqlite_backup_preserves_committed_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); source = root / "auth.db"; backup = root / "backup"; backup.mkdir()
            with sqlite3.connect(source) as db:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("CREATE TABLE users(id integer)")
                db.execute("INSERT INTO users VALUES(42)")
            deploy.backup_data({"WC_AUTH_DB": source}, backup)
            with sqlite3.connect(backup / "auth.sqlite3.backup") as db:
                self.assertEqual(db.execute("SELECT id FROM users").fetchone()[0], 42)

    def test_rollback_exports_new_public_messages_without_private_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); original = root / "global_chat.json"; reviews = root / "guest_reviews.json"
            original.write_text('[{"id":"old","text":"previous"}]')
            with sqlite3.connect(root / "moderation.sqlite3") as db:
                db.executescript("CREATE TABLE imports(name text); CREATE TABLE messages(id text,scope text,payload text,edited integer,hidden integer,created_at real);")
                db.execute("INSERT INTO imports VALUES(?)", (str(original),))
                db.execute("INSERT INTO messages VALUES(?,?,?,?,?,?)", ("new", "global", json.dumps({"id": "new", "text": "latest", "ip": "private", "sessionToken": "private", "wc_profiles": {"name": "Guest", "ip": "private"}}), 0, 0, 1))
            actual_install = deploy.install_bytes
            def write(path, data, **kwargs): actual_install(path, data)
            with patch.object(deploy, "STATE", root), patch.object(deploy, "install_bytes", side_effect=write):
                deploy.export_for_rollback({"WC_GLOBAL_CHAT_FILE": original, "WC_GUEST_REVIEWS_FILE": reviews})
            self.assertEqual(json.loads(original.read_text()), [{"id": "new", "text": "latest", "wc_profiles": {"name": "Guest"}}])
            self.assertFalse(reviews.exists())

    def test_unexpected_live_path_is_rejected_before_service_commands(self):
        with tempfile.TemporaryDirectory() as tmp:
            link = Path(tmp) / "current"; link.symlink_to(tmp)
            with patch.object(deploy, "CURRENT", link), patch.object(deploy.os, "geteuid", return_value=0), patch.object(deploy, "run") as run:
                with self.assertRaisesRegex(RuntimeError, "Unexpected current release"):
                    deploy.preflight({})
                run.assert_not_called()


if __name__ == "__main__": unittest.main()
