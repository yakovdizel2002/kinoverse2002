#!/usr/bin/env python3
"""Prepare the pinned, reviewed release using Git objects already fetched on VPS.

No checkout changes, archive downloads, copied credentials or interactive steps
are needed after the operator authenticates to the VPS once.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path("/root/wcinema-git")
BASE = "341887338e7060d0cbdb1b6a6264684178ae5c96"
REVISION = "76401623cc5229e92ca51189542e0f10185c4ca1"
DRIVER_REVISION = "744ccb219a773aa1a259594cf105d89e94d1e3a7"
PREVIOUS_API = "256057f9ab80dc6d17dfbee6d0f75501fdd528310f17eba28783fcfdbf56ee5d"


def git(*args):
    return subprocess.check_output(["git", "-C", str(REPO), *args])


def prepare(folder):
    subprocess.run(["git", "-C", str(REPO), "merge-base", "--is-ancestor", REVISION,
                    "origin/feat/admin-moderation"], check=True)
    subprocess.run(["git", "-C", str(REPO), "merge-base", "--is-ancestor", DRIVER_REVISION,
                    "origin/feat/admin-moderation"], check=True)
    files = {"deploy.py": git("show", DRIVER_REVISION + ":deployment/deploy-moderation.py"),
             "repair-pillow-permissions.py": git("show", DRIVER_REVISION + ":deployment/repair-pillow-permissions.py")}
    for name in ("watch_party.py", "moderation.py", "avatars.py", "test_moderation.py"):
        files["api/" + name] = git("show", REVISION + ":local-player/" + name).replace(b"\r\n", b"\n")
    files["web.patch"] = git("diff", "--binary", BASE, REVISION, "--", "app", "package.json", "package-lock.json")
    manifest = {"revision": REVISION, "installer_revision": DRIVER_REVISION, "previous_api_sha256": PREVIOUS_API,
                "files": {name: hashlib.sha256(value).hexdigest() for name, value in files.items()}}
    files["manifest.json"] = json.dumps(manifest, indent=2).encode()
    for name, value in files.items():
        target = folder / name
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        target.write_bytes(value)
        target.chmod(0o600)


if __name__ == "__main__":
    if os.geteuid() != 0:
        raise SystemExit("Run as root after SSH authentication")
    os.umask(0o077)
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--resume", nargs=3, metavar=("BACKUP", "WEB", "API_STAGE"))
    args = parser.parse_args()
    folder = Path(tempfile.mkdtemp(prefix="wcinema-admin-install.", dir="/root"))
    prepare(folder)
    print("PREPARED_REVIEWED_RELEASE", REVISION, flush=True)
    print("INSTALLER_DIRECTORY", folder, flush=True)
    command = [sys.executable, str(folder / "deploy.py")]
    if args.resume:
        command.extend(["--resume", *args.resume])
    sys.exit(subprocess.call(command))
