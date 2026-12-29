"""Build an explicit deployment bundle. Includes no environment or user data."""
import hashlib
import io
import json
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "341887338e7060d0cbdb1b6a6264684178ae5c96"
PREVIOUS_API = "256057f9ab80dc6d17dfbee6d0f75501fdd528310f17eba28783fcfdbf56ee5d"
subprocess.run(["git", "diff", "--quiet", "HEAD", "--", "app", "package.json", "package-lock.json", "local-player", "deployment/deploy-moderation.py"], cwd=ROOT, check=True)
revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT).decode().strip()
prefix = "wcinema-update-" + revision[:12]
files = {"deploy.py": (ROOT / "deployment/deploy-moderation.py").read_bytes(),
         "repair-pillow-permissions.py": (ROOT / "deployment/repair-pillow-permissions.py").read_bytes()}
for name in ("watch_party.py", "moderation.py", "avatars.py", "test_moderation.py"):
    files["api/" + name] = (ROOT / "local-player" / name).read_bytes().replace(b"\r\n", b"\n")
files["web.patch"] = subprocess.check_output(["git", "diff", "--binary", BASE, "HEAD", "--", "app", "package.json", "package-lock.json"], cwd=ROOT)
files["manifest.json"] = json.dumps({"revision": revision, "previous_api_sha256": PREVIOUS_API,
    "files": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}}, indent=2).encode()
(ROOT / "out").mkdir(exist_ok=True)
destination = ROOT / "out/wcinema-update.tar.gz"
with tarfile.open(destination, "w:gz") as archive:
    for name, data in files.items():
        info = tarfile.TarInfo(prefix + "/" + name)
        info.size = len(data); info.mode = 0o600
        archive.addfile(info, io.BytesIO(data))
print("BUNDLE", destination)
print("REMOTE_INSTALLER", "/root/" + prefix + "/deploy.py")
print("SHA256", hashlib.sha256(destination.read_bytes()).hexdigest())
