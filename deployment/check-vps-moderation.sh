#!/usr/bin/env bash
# Read-only compatibility check. Fetches Git objects and writes private diagnostic
# files, but never applies patches, installs packages, or restarts a service.
set -euo pipefail
umask 077
REPO=/root/wcinema-git
API=/opt/wcinema-player
BASE=341887338e7060d0cbdb1b6a6264684178ae5c96
FEATURE=8cc141467783d7bbb8c7f3529a53a1ba0f0eb3b3
LIVE=$(readlink -f /opt/wcinema/current)
case "$LIVE" in /opt/wcinema/*) ;; *) echo 'Unexpected active release path'; exit 1;; esac
test -d "$API"
test "$(systemctl show wcinema-player -p WorkingDirectory --value)" = "$API"
test "$(systemctl show wcinema-player -p User --value)" = www-data
test "$(systemctl show wcinema-web -p User --value)" = wcinema
printf 'ACTIVE_RELEASE %s\nAPI_DIRECTORY %s\n' "$LIVE" "$API"
git -C "$REPO" status --short --branch
GIT_SSH_COMMAND='ssh -i /root/.ssh/github_wcinema_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes' \
  git -C "$REPO" fetch origin feat/admin-moderation
git -C "$REPO" merge-base --is-ancestor "$FEATURE" FETCH_HEAD
CHECK_DIR=$(mktemp -d /root/wcinema-moderation-check.XXXXXX)
git -C "$REPO" diff --binary "$BASE" "$FEATURE" -- app package.json package-lock.json > "$CHECK_DIR/web.patch"
git -C "$REPO" diff --binary "$BASE" "$FEATURE" -- local-player/watch_party.py local-player/moderation.py local-player/avatars.py > "$CHECK_DIR/api.patch"
ok=1
if git -C "$LIVE" apply --check "$CHECK_DIR/web.patch"; then
  echo 'WEB_PATCH_COMPATIBLE'
else
  echo 'WEB_HAS_DIFFERENCES_NEEDING_MERGE'
  ok=0
fi
if git -C "$API" apply --check -p2 "$CHECK_DIR/api.patch"; then
  echo 'API_PATCH_COMPATIBLE'
else
  echo 'API_HAS_DIFFERENCES_NEEDING_MERGE'
  ok=0
fi
"$API/venv/bin/python" - <<'PY'
import importlib.metadata as m
for name in ('fastapi', 'uvicorn', 'httpx', 'Pillow'):
    try:
        print('PYTHON_PACKAGE', name, m.version(name))
    except m.PackageNotFoundError:
        print('PYTHON_PACKAGE_MISSING', name)
PY
if test -e /var/lib/wcinema; then
  stat -c 'STATE_DIRECTORY %U:%G %a' /var/lib/wcinema
fi
# Report data paths only. Never dump the environment or credentials.
API_PID=$(systemctl show wcinema-player -p MainPID --value)
python3 - "$API_PID" "$API" <<'PY'
import os, pathlib, sys
pid, api = sys.argv[1:]
raw = pathlib.Path('/proc', pid, 'environ').read_bytes()
values = dict(item.split(b'=',1) for item in raw.split(b'\0') if b'=' in item)
for name, default in [('WC_GLOBAL_CHAT_FILE', api+'/global_chat.json'),
                      ('WC_GUEST_REVIEWS_FILE', api+'/guest_reviews.json'),
                      ('WC_AUTH_DB', api+'/auth.db'), ('WC_MODERATION_DB', '')]:
    path = os.fsdecode(values.get(name.encode(), os.fsencode(default)))
    print('DATA_PATH', name, path or '(not configured)')
PY
curl -sS --max-time 20 -X POST \
  'https://syxsczmizpmmafcbxhzu.supabase.co/functions/v1/wc-community' \
  -H 'Content-Type: application/json' -d '{"action":"chat_identity"}' \
  -w '\nFUNCTION_HTTP_STATUS %{http_code}\n'
printf 'CHECK_FILES %s\n' "$CHECK_DIR"
if test "$ok" = 1; then echo 'COMPATIBILITY_CHECK_PASSED'; else echo 'NO_SOURCE_FILES_CHANGED; MERGE_REQUIRED'; fi
