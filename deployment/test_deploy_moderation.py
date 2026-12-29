import importlib.util
import json
import sqlite3
import tempfile
import os
import time
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("deploy", Path(__file__).with_name("deploy-moderation.py"))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)
permissions_spec = importlib.util.spec_from_file_location("permissions", Path(__file__).with_name("repair-pillow-permissions.py"))
permissions = importlib.util.module_from_spec(permissions_spec)
permissions_spec.loader.exec_module(permissions)


class DeploymentTests(unittest.TestCase):
    def test_pillow_repair_changes_only_distribution_owned_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            prefix = Path(tmp); site = prefix / "lib/site-packages"; package = site / "PIL"
            package.mkdir(parents=True); package.chmod(0o700)
            source = package / "Image.py"; source.write_text("verified source"); source.chmod(0o600)
            private = site / "other-private-file"; private.write_text("private"); private.chmod(0o600)
            class Distribution:
                files = ["PIL/Image.py"]
                def locate_file(self, name): return site / name
            self.assertEqual(permissions.repair(prefix, Distribution()), 2)
            self.assertEqual(source.stat().st_mode & 0o777, 0o644)
            self.assertEqual(package.stat().st_mode & 0o777, 0o755)
            self.assertEqual(private.stat().st_mode & 0o777, 0o600)
            self.assertEqual(source.read_text(), "verified source")

    def test_resume_validates_existing_build_and_rejects_later_source_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); backups = root / "backups"; webs = root / "webs"; api = root / "api"; bundle = root / "bundle"
            backup = backups / "wcinema-admin-backup.test"; web = webs / "release-admin-test"; stage = api / ".moderation-check-test"
            for directory in (backup, web / "app", web / ".next", stage, bundle / "api", webs / "release-before"): directory.mkdir(parents=True)
            current = root / "current"; current.symlink_to(webs / "release-before")
            (backup / "watch_party.py").write_bytes(b"previous")
            manifest = {"revision": "reviewed", "previous_api_sha256": deploy.digest(backup / "watch_party.py")}
            (backup / "release.json").write_text(json.dumps({"revision": "reviewed", "previous_link": str(current.resolve())}))
            (web / ".next/required-server-files.json").write_text(json.dumps({"appDir": str(web)}))
            (web / ".next/BUILD_ID").write_text("build")
            source = web / "app/page.tsx"; source.write_text("reviewed code")
            for name in deploy.CODE_FILES + ("test_moderation.py",):
                (stage / name).write_bytes(b"source"); (bundle / "api" / name).write_bytes(b"source")
            stamp = time.time() + 5; os.utime(web / ".next/BUILD_ID", (stamp, stamp))
            with patch.multiple(deploy, BACKUP_PARENT=backups, WEB_PARENT=webs, API=api, HERE=bundle, CURRENT=current), patch.object(deploy, "run") as run:
                self.assertEqual(deploy.resume_paths([backup, web, stage], manifest), (backup, web, stage))
                run.assert_called_once()
                os.utime(source, (stamp + 10, stamp + 10))
                with self.assertRaisesRegex(RuntimeError, "Source changed"):
                    deploy.resume_paths([backup, web, stage], manifest)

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
