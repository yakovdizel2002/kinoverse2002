#!/usr/bin/env python3
"""Install the reviewed moderation release on the observed WCinema VPS.

Run only from the generated private deployment bundle. No parser paths or
services are accessed. Live source changes require an exact reviewed digest.
"""
import hashlib
import json
import os
import pwd
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = Path("/opt/wcinema-player")
CURRENT = Path("/opt/wcinema/current")
NODE = Path("/opt/wcinema/node/bin")
STATE = Path("/var/lib/wcinema-moderation")
BACKUP_PARENT = Path("/root")
WEB_PARENT = Path("/opt/wcinema")
DROPIN = Path("/etc/systemd/system/wcinema-player.service.d/90-admin-moderation.conf")
CONFIG = f"""# Installed by the reviewed WCinema moderation release.
[Service]
StateDirectory=wcinema-moderation
StateDirectoryMode=0700
Environment=WC_MODERATION_DB={STATE}/moderation.sqlite3
Environment=WC_AVATAR_DIR={STATE}/avatars
ExecStart=
ExecStart={API}/venv/bin/uvicorn server:app --host 127.0.0.1 --port 8000 --proxy-headers --forwarded-allow-ips=127.0.0.1 --ws-max-size=8192
""".encode()
CODE_FILES = ("watch_party.py", "moderation.py", "avatars.py")


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def run(args, *, cwd=None, user=None, env=None, capture=False, umask=-1):
    args = [str(a) for a in args]
    if user:
        args = ["runuser", "-u", user, "--"] + args
    result = subprocess.run(args, cwd=cwd, env=env, check=True, umask=umask,
                            stdout=subprocess.PIPE if capture else None, text=True)
    return result.stdout.strip() if capture else None


def service(name, property_name):
    return run(["systemctl", "show", name, "-p", property_name, "--value"], capture=True)


def http(url, data=None):
    request = urllib.request.Request(url, data=data,
        headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            return response.status, response.read(65536)
    except urllib.error.HTTPError as response:
        return response.code, response.read(65536)


def wait_http(port, path="/", expected=200):
    for _ in range(40):
        try:
            status, body = http(f"http://127.0.0.1:{port}{path}")
            if status == expected:
                return body
        except (OSError, TimeoutError):
            pass
        time.sleep(0.5)
    raise RuntimeError(f"Readiness failed on localhost port {port}, route {path}")


def install_bytes(path, data, user=None, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".wcinema-admin-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, mode)
        if user:
            account = pwd.getpwnam(user)
            os.chown(temporary, account.pw_uid, account.pw_gid)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def owned_tree(path, user):
    account = pwd.getpwnam(user)
    os.chown(path, account.pw_uid, account.pw_gid)
    for root, dirs, files in os.walk(path, followlinks=False):
        for name in dirs + files:
            os.chown(Path(root) / name, account.pw_uid, account.pw_gid, follow_symlinks=False)


def swap_link(target):
    temporary = CURRENT.with_name(".current-admin-" + str(os.getpid()))
    try:
        os.symlink(str(target), temporary)
        os.replace(temporary, CURRENT)
    finally:
        temporary.unlink(missing_ok=True)


def legacy_paths():
    names = {"WC_GLOBAL_CHAT_FILE": "global_chat.json", "WC_GUEST_REVIEWS_FILE": "guest_reviews.json", "WC_AUTH_DB": "auth.db"}
    values = {}
    raw = Path("/proc", service("wcinema-player", "MainPID"), "environ").read_bytes()
    for entry in raw.split(b"\0"):
        name, sep, value = entry.partition(b"=")
        if sep and os.fsdecode(name) in names:
            values[os.fsdecode(name)] = os.fsdecode(value)
        if name == b"WC_MODERATION_DB" and value:
            raise RuntimeError("A moderation database is already configured; inspect it before replacing settings")
    result = {name: Path(values.get(name) or API / filename).resolve() for name, filename in names.items()}
    if any(not path.is_relative_to(API) for path in result.values()):
        raise RuntimeError("Data paths differ from the reviewed API directory")
    return result


def backup_data(paths, folder):
    for name, path in paths.items():
        if not path.exists():
            continue
        if name == "WC_AUTH_DB":
            with sqlite3.connect("file:" + str(path) + "?mode=ro", uri=True) as source:
                with sqlite3.connect(folder / "auth.sqlite3.backup") as target:
                    source.backup(target)
        else:
            shutil.copy2(path, folder / path.name)


def ignore_release(directory, names):
    # Keep every public asset, including names that resemble build directories.
    if "public" in Path(directory).parts:
        return []
    return shutil.ignore_patterns("node_modules", ".next", ".git", ".npm-cache", "__pycache__", ".venv", "venv", "out", "previous-release", "*.db", "*.db-*", "*.sqlite3", "*.sqlite3-*", "global_chat.json", "guest_reviews.json")(directory, names)


def release_size(root):
    total = 0
    for folder, dirs, files in os.walk(root, followlinks=False):
        excluded = set(ignore_release(folder, dirs + files))
        dirs[:] = [name for name in dirs if name not in excluded]
        for name in files:
            path = Path(folder) / name
            if name not in excluded and not path.is_symlink():
                total += path.stat().st_size
    return total


def export_for_rollback(paths):
    """Preserve new public posts if reverting to the old JSON implementation."""
    database = STATE / "moderation.sqlite3"
    if not database.is_file():
        return
    with sqlite3.connect("file:" + str(database) + "?mode=ro", uri=True) as db:
        for key, scope, limit in (("WC_GLOBAL_CHAT_FILE", "global", 100), ("WC_GUEST_REVIEWS_FILE", "reviews", 200)):
            path = paths[key]
            imported = db.execute("SELECT 1 FROM imports WHERE name=?", (str(path),)).fetchone()
            if path.exists() and not imported:
                continue
            rows = db.execute("SELECT payload,edited FROM messages WHERE scope=? AND hidden=0 ORDER BY created_at DESC,id DESC LIMIT ?", (scope, limit)).fetchall()
            if not imported and not rows:
                continue
            public = []
            for raw, edited in reversed(rows):
                row = json.loads(raw)
                allowed = ("id", "clientId", "name", "username", "text", "at", "film", "body", "rating", "updated_at", "wc_profiles", "guest")
                item = {k: row[k] for k in allowed if k in row}
                if isinstance(item.get("wc_profiles"), dict):
                    item["wc_profiles"] = {k: item["wc_profiles"][k] for k in ("name", "username", "photo") if k in item["wc_profiles"]}
                public.append(item)
            install_bytes(path, json.dumps(public, ensure_ascii=False).encode(), user="www-data")


def preflight(manifest, resume=False):
    if os.geteuid() != 0:
        raise RuntimeError("Run this reviewed installer as root")
    if not CURRENT.is_symlink() or not CURRENT.resolve().is_relative_to("/opt/wcinema"):
        raise RuntimeError("Unexpected current release link")
    if API.is_symlink() or API.resolve() != API or not API.is_dir():
        raise RuntimeError("Unexpected real API directory; refusing to follow a different source tree")
    if service("wcinema-web", "User") != "wcinema" or service("wcinema-web", "WorkingDirectory") != str(CURRENT):
        raise RuntimeError("Web service settings changed")
    if service("wcinema-player", "User") != "www-data" or service("wcinema-player", "WorkingDirectory") != str(API):
        raise RuntimeError("API service settings changed")
    executable = service("wcinema-player", "ExecStart")
    if str(API / "venv/bin/uvicorn") not in executable or "--port 8000" not in executable or "--host 127.0.0.1" not in executable:
        raise RuntimeError("API startup command changed")
    if DROPIN.exists() or STATE.exists():
        raise RuntimeError("Moderation settings/data already exist; preserve them and inspect instead of reinstalling")
    if (API / "watch_party.py").is_symlink() or digest(API / "watch_party.py") != manifest["previous_api_sha256"]:
        raise RuntimeError("API source changed since review; no live files were overwritten")
    for name in ("moderation.py", "avatars.py"):
        if (API / name).exists():
            raise RuntimeError("An unreviewed API module already exists: " + name)
    for name, expected in manifest["files"].items():
        if not (HERE / name).is_file() or digest(HERE / name) != expected:
            raise RuntimeError("Bundle integrity mismatch: " + name)
    mem = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
    if not resume and int(mem["MemAvailable"].strip().split()[0]) < 1400 * 1024:
        raise RuntimeError("Less than 1400 MiB available RAM; postpone the build")
    required = 128 * 1024**2 if resume else max(3 * 1024**3, release_size(CURRENT.resolve()) + 1536 * 1024**2)
    if shutil.disk_usage("/opt/wcinema").free < required:
        raise RuntimeError("Insufficient disk space for the staged assets, dependencies and build")
    for command in ("runuser", "git", "systemctl"):
        if not shutil.which(command):
            raise RuntimeError("Missing command: " + command)
    for path in (NODE / "node", NODE / "npm", API / "venv/bin/python"):
        if not path.is_file():
            raise RuntimeError("Missing runtime: " + str(path))
    if http("http://127.0.0.1:8000/health")[0] != 200:
        raise RuntimeError("Existing API is not healthy")
    status, body = http("https://syxsczmizpmmafcbxhzu.supabase.co/functions/v1/wc-community", b'{"action":"chat_identity"}')
    if status != 401 or json.loads(body).get("detail") != "Войди в аккаунт заново":
        raise RuntimeError("Deploy the updated Supabase function before updating the VPS")


def resume_paths(paths, manifest):
    backup, web, api_stage = (Path(path) for path in paths)
    expected = ((backup, BACKUP_PARENT, "wcinema-admin-backup."),
                (web, WEB_PARENT, "release-admin-"), (api_stage, API, ".moderation-check-"))
    for path, parent, prefix in expected:
        if path.is_symlink() or not path.is_dir() or path.resolve().parent != parent or not path.name.startswith(prefix):
            raise RuntimeError("Unexpected resume directory")
    record = json.loads((backup / "release.json").read_text())
    previous = Path(record["previous_link"])
    if not previous.is_absolute():
        previous = CURRENT.parent / previous
    if record["revision"] != manifest["revision"] or CURRENT.resolve() != previous.resolve():
        raise RuntimeError("The live release changed since preparation; resume cancelled")
    if digest(backup / "watch_party.py") != manifest["previous_api_sha256"]:
        raise RuntimeError("Backup does not match the reviewed API")
    build = web / ".next/BUILD_ID"
    if not build.is_file() or not build.read_text().strip():
        raise RuntimeError("The prepared web build is missing")
    if json.loads((web / ".next/required-server-files.json").read_text()).get("appDir") != str(web):
        raise RuntimeError("The prepared build belongs to a different directory")
    for source in list((web / "app").rglob("*")) + [web / "package.json", web / "package-lock.json", web / "next.config.mjs", web / "tsconfig.json"]:
        if source.is_file() and source.stat().st_mtime > build.stat().st_mtime + 1:
            raise RuntimeError("Source changed after the web build; it cannot be reused")
    run(["git", "apply", "--reverse", "--check", HERE / "web.patch"], cwd=web)
    for name in CODE_FILES + ("test_moderation.py",):
        if (api_stage / name).read_bytes() != (HERE / "api" / name).read_bytes():
            raise RuntimeError("The API staging files changed")
    return backup, web, api_stage


def deploy(resume=None):
    manifest = json.loads((HERE / "manifest.json").read_text())
    preflight(manifest, resume=bool(resume))
    live, old_link, paths = CURRENT.resolve(), os.readlink(CURRENT), legacy_paths()
    if resume:
        backup, web, api_stage = resume_paths(resume, manifest)
        print("REUSING_VERIFIED_WEB_BUILD", web, flush=True)
    else:
        backup = Path(tempfile.mkdtemp(prefix="wcinema-admin-backup.", dir=BACKUP_PARENT))
        web = Path(tempfile.mkdtemp(prefix="release-admin-", dir=WEB_PARENT))
        api_stage = Path(tempfile.mkdtemp(prefix=".moderation-check-", dir=API))
    print("BACKUP_DIRECTORY", backup, flush=True)
    originals = {}
    for name in CODE_FILES:
        path = API / name
        originals[name] = path.read_bytes() if path.is_file() else None
        if originals[name] is not None and not resume:
            (backup / name).write_bytes(originals[name])
    if not resume:
        (backup / "release.json").write_text(json.dumps({"previous_link": old_link, "revision": manifest["revision"]}))
    web_changed = api_changed = False
    stage_process = None
    stage_log = None
    try:
        env = {**os.environ, "PATH": str(NODE) + ":" + os.environ.get("PATH", "/usr/bin:/bin"),
               "NEXT_TELEMETRY_DISABLED": "1", "npm_config_cache": str(web / ".npm-cache")}
        if not resume:
            print("PREPARING_ISOLATED_WEB_RELEASE", web, flush=True)
            shutil.copytree(live, web, dirs_exist_ok=True, symlinks=True, ignore=ignore_release)
            for name in ("next-env.d.ts", "tsconfig.json", "package-lock.json", "package.json", "next.config.mjs"):
                candidate = web / name
                if candidate.is_symlink():
                    install_bytes(candidate, candidate.read_bytes(), mode=0o644)
            run(["git", "apply", "--check", HERE / "web.patch"], cwd=web)
            run(["git", "apply", HERE / "web.patch"], cwd=web)
            owned_tree(web, "wcinema")
            run([NODE / "npm", "ci", "--include=dev", "--no-audit", "--no-fund"], cwd=web, user="wcinema", env=env)
            run([NODE / "npm", "run", "build"], cwd=web, user="wcinema", env=env)
            run([NODE / "node", "checks.mjs"], cwd=web, user="wcinema", env=env)
        import socket
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
        stage_log = (backup / ("staged-web-" + str(time.time_ns()) + ".log")).open("wb")
        stage_process = subprocess.Popen(["runuser", "-u", "wcinema", "--", str(NODE / "node"), "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(port)], cwd=web, env=env, stdout=stage_log, stderr=subprocess.STDOUT, start_new_session=True)
        wait_http(port); wait_http(port, "/admin"); wait_http(port, "/api/playback-error", 403)
        print("STAGED_WEB_PASSED", flush=True)
        run([API / "venv/bin/python", "-m", "pip", "install", "--only-binary=:all:", "Pillow==13.0.0"], umask=0o022)
        run([API / "venv/bin/python", HERE / "repair-pillow-permissions.py"])
        run([API / "venv/bin/python", "-c", "from PIL import Image; print('PILLOW_RUNTIME_ACCESS_OK', Image.__version__)"], user="www-data")
        for name in CODE_FILES + ("test_moderation.py",):
            shutil.copyfile(HERE / "api" / name, api_stage / name)
        owned_tree(api_stage, "www-data")
        test_env = {**os.environ, "WC_MODERATION_DB": str(api_stage / "verification.sqlite3")}
        run([API / "venv/bin/python", "-m", "unittest", "test_moderation", "-v"], cwd=api_stage, user="www-data", env=test_env)
        print("STAGED_API_PASSED", flush=True)
        if CURRENT.resolve() != live or digest(API / "watch_party.py") != manifest["previous_api_sha256"]:
            raise RuntimeError("A parallel deployment changed the live release/API; activation cancelled")
        api_changed = True
        run(["systemctl", "stop", "wcinema-player"])
        backup_data(paths, backup)
        for name in CODE_FILES:
            install_bytes(API / name, (HERE / "api" / name).read_bytes(), "www-data", 0o644)
        install_bytes(DROPIN, CONFIG, mode=0o644)
        run(["systemctl", "daemon-reload"])
        run(["systemctl", "start", "wcinema-player"])
        wait_http(8000, "/health")
        public_chat = json.loads(wait_http(8000, "/api/party/global-chat"))
        if any("ip" in item or "user_id" in item for item in public_chat.get("messages", [])):
            raise RuntimeError("Private metadata appeared in a public response")
        wait_http(8000, "/api/party/admin/data", 403)
        if CURRENT.resolve() != live:
            raise RuntimeError("A parallel deployment switched current; refusing to replace its release")
        swap_link(web)
        web_changed = True
        run(["systemctl", "restart", "wcinema-web"])
        wait_http(3000); wait_http(3000, "/admin"); wait_http(3000, "/api/playback-error", 403)
        if CURRENT.resolve() != web:
            raise RuntimeError("Another deployment changed current during verification")
        (web / ".wcinema-admin-revision").write_text(manifest["revision"] + "\n")
        print("DEPLOYMENT_SUCCEEDED", flush=True)
        print("ADMIN_URL https://wcinema.online/admin", flush=True)
        print("ACTIVE_RELEASE", web, flush=True)
        print("BACKUP_DIRECTORY", backup, flush=True)
        print("PARSER_SERVICES_AND_FILES_UNTOUCHED", flush=True)
    except BaseException:
        if web_changed:
            if CURRENT.resolve() == web:
                swap_link(old_link)
                run(["systemctl", "restart", "wcinema-web"])
            else:
                print("ROLLBACK_WARNING: another deployment owns current; its link was preserved", flush=True)
        if api_changed:
            expected = {name: (HERE / "api" / name).read_bytes() for name in CODE_FILES}
            unchanged = all(not (API / name).is_file() or (API / name).read_bytes() in (originals[name], expected[name]) for name in CODE_FILES)
            safe_config = not DROPIN.exists() or DROPIN.read_bytes() == CONFIG
            if unchanged and safe_config:
                run(["systemctl", "stop", "wcinema-player"])
                try:
                    export_for_rollback(paths)
                except (OSError, sqlite3.Error):
                    print("ROLLBACK_WARNING: keep the moderation database for recovery of newer messages", flush=True)
                for name in CODE_FILES:
                    if originals[name] is not None:
                        install_bytes(API / name, originals[name], "www-data", 0o644)
                    elif (API / name).is_file() and (API / name).read_bytes() == expected[name]:
                        (API / name).unlink()
                if DROPIN.exists() and DROPIN.read_bytes() == CONFIG:
                    DROPIN.unlink()
                run(["systemctl", "daemon-reload"])
                run(["systemctl", "start", "wcinema-player"])
                print("API_CODE_ROLLED_BACK; USER_DATABASES_RETAINED", flush=True)
            else:
                print("ROLLBACK_WARNING: API files changed by another process; no foreign source was overwritten", flush=True)
        print("INSTALLATION_FAILED; BACKUPS_RETAINED", backup, flush=True)
        raise
    finally:
        if stage_process:
            try:
                os.killpg(stage_process.pid, signal.SIGTERM)
                stage_process.wait(timeout=10)
            except ProcessLookupError:
                pass
            except subprocess.TimeoutExpired:
                os.killpg(stage_process.pid, signal.SIGKILL)
                stage_process.wait()
        if stage_log:
            stage_log.close()


if __name__ == "__main__":
    import fcntl
    def interrupted(signum, frame):
        raise InterruptedError("Deployment interrupted; reverting owned changes")
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    try:
        with open("/run/lock/wcinema-admin-deploy.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            import argparse
            parser = argparse.ArgumentParser()
            parser.add_argument("--resume", nargs=3, metavar=("BACKUP", "WEB", "API_STAGE"))
            deploy(resume=parser.parse_args().resume)
    except Exception as error:
        print("ERROR", type(error).__name__, str(error), flush=True)
        sys.exit(1)
