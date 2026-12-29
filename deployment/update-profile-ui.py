#!/usr/bin/env python3
"""Stage and activate the requested profile UI without changing the Python API."""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path("/root/wcinema-git")
HELPER_REVISION = "744ccb219a773aa1a259594cf105d89e94d1e3a7"


def git(*args):
    return subprocess.check_output(["git", "-C", str(REPO), *args])


def prepare(folder, base, revision):
    if not re.fullmatch(r"[a-f0-9]{40}", base) or not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise RuntimeError("Invalid revision marker")
    for ancestor, descendant in ((base, revision), (revision, "origin/feat/admin-moderation")):
        subprocess.run(["git", "-C", str(REPO), "merge-base", "--is-ancestor", ancestor, descendant], check=True)
    if git("diff", "--name-only", base, revision, "--", "package.json", "package-lock.json").strip():
        raise RuntimeError("This UI updater requires unchanged dependency manifests")
    (folder / "helpers.py").write_bytes(git("show", HELPER_REVISION + ":deployment/deploy-moderation.py"))
    (folder / "web.patch").write_bytes(git("diff", "--binary", base, revision, "--", "app"))


def main(revision):
    if os.geteuid() != 0:
        raise RuntimeError("Run after authenticating to the VPS as root")
    os.umask(0o077)
    current = Path("/opt/wcinema/current")
    if not current.is_symlink() or not current.resolve().is_relative_to("/opt/wcinema"):
        raise RuntimeError("Unexpected active release path")
    live, previous = current.resolve(), os.readlink(current)
    base = (live / ".wcinema-admin-revision").read_text().strip()
    folder = Path(tempfile.mkdtemp(prefix="wcinema-profile-update.", dir="/root"))
    prepare(folder, base, revision)
    spec = importlib.util.spec_from_file_location("web_helpers", folder / "helpers.py")
    h = importlib.util.module_from_spec(spec); spec.loader.exec_module(h)
    if h.service("wcinema-web", "User") != "wcinema" or h.service("wcinema-web", "WorkingDirectory") != str(current):
        raise RuntimeError("Web service settings changed")
    if base == revision:
        h.wait_http(3000)
        print("PROFILE_UI_ALREADY_CURRENT"); return
    memory = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
    if int(memory["MemAvailable"].strip().split()[0]) < 1400 * 1024:
        raise RuntimeError("Insufficient available RAM for a safe web build")
    required = h.release_size(live) + h.release_size(live / "node_modules") + 1024**3
    if shutil.disk_usage(live).free < required:
        raise RuntimeError("Insufficient free disk space for the staged web build")
    web = Path(tempfile.mkdtemp(prefix="release-profile-", dir="/opt/wcinema"))
    (folder / "previous.json").write_text(json.dumps({"previous_link": previous, "base": base, "revision": revision, "stage": str(web)}))
    print("PROFILE_UPDATE_BACKUP", folder, flush=True)
    h.shutil.copytree(live, web, dirs_exist_ok=True, symlinks=True, ignore=h.ignore_release)
    for name in ("next-env.d.ts", "tsconfig.json", "package-lock.json", "package.json", "next.config.mjs"):
        candidate = web / name
        if candidate.is_symlink(): h.install_bytes(candidate, candidate.read_bytes(), mode=0o644)
    h.run(["git", "apply", "--check", folder / "web.patch"], cwd=web)
    h.run(["git", "apply", folder / "web.patch"], cwd=web)
    if (web / "package-lock.json").read_bytes() != (live / "package-lock.json").read_bytes():
        raise RuntimeError("Dependency lockfile changed")
    print("REUSING_INSTALLED_DEPENDENCIES", flush=True)
    h.run(["cp", "-a", "--reflink=auto", (live / "node_modules").resolve(), web / "node_modules"])
    h.owned_tree(web, "wcinema")
    env = {**os.environ, "PATH": str(h.NODE) + ":" + os.environ.get("PATH", "/usr/bin:/bin"), "NEXT_TELEMETRY_DISABLED": "1"}
    h.run([h.NODE / "npm", "run", "build"], cwd=web, user="wcinema", env=env)
    h.run([h.NODE / "node", "checks.mjs"], cwd=web, user="wcinema", env=env)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]
    activated = False
    with (folder / "staged-web.log").open("wb") as log:
        process = subprocess.Popen(["runuser", "-u", "wcinema", "--", str(h.NODE / "node"), "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(port)], cwd=web, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            h.wait_http(port); h.wait_http(port, "/admin"); h.wait_http(port, "/api/playback-error", 403)
            if current.resolve() != live:
                raise RuntimeError("Another deployment changed current; activation cancelled")
            h.swap_link(web); activated = True
            h.run(["systemctl", "restart", "wcinema-web"])
            h.wait_http(3000); h.wait_http(3000, "/admin"); h.wait_http(3000, "/api/playback-error", 403)
            if current.resolve() != web:
                raise RuntimeError("Another deployment changed current during verification")
            (web / ".wcinema-admin-revision").write_text(revision + "\n")
            print("PROFILE_UI_DEPLOYED", revision, flush=True)
            print("ACTIVE_RELEASE", web, flush=True)
            print("API_AND_PARSER_UNCHANGED", flush=True)
        except BaseException:
            if activated and current.resolve() == web:
                h.swap_link(previous)
                h.run(["systemctl", "restart", "wcinema-web"])
                print("PREVIOUS_WEB_RELEASE_RESTORED", flush=True)
            raise
        finally:
            try:
                os.killpg(process.pid, signal.SIGTERM); process.wait(timeout=10)
            except ProcessLookupError:
                pass
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL); process.wait()


if __name__ == "__main__":
    def interrupted(signum, frame): raise InterruptedError("Profile update interrupted")
    signal.signal(signal.SIGHUP, interrupted); signal.signal(signal.SIGTERM, interrupted)
    parser = argparse.ArgumentParser(); parser.add_argument("--revision", required=True)
    try:
        import fcntl
        with open("/run/lock/wcinema-admin-deploy.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            main(parser.parse_args().revision)
    except Exception as error:
        print("ERROR", type(error).__name__, str(error), flush=True); sys.exit(1)
