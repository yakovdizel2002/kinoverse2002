#!/usr/bin/env python3
"""Run the audit in a background unit; optionally install the reviewed web changes."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

REPO = Path('/root/wcinema-git')
NODE = Path('/opt/wcinema/node/bin')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--revision', required=True)
    parser.add_argument('--update-web', action='store_true')
    parser.add_argument('--worker', action='store_true')
    args = parser.parse_args()
    if os.geteuid() != 0 or not re.fullmatch(r'[a-f0-9]{40}', args.revision):
        raise RuntimeError('Root and a full reviewed Git revision are required')
    os.umask(0o077)
    env = {**os.environ, 'PATH': str(NODE) + ':' + os.environ.get('PATH', '/usr/bin:/bin')}
    if args.worker:
        folder = Path(__file__).resolve().parent
        if args.update_web:
            subprocess.run(['python3', str(folder / 'update-web.py'), '--revision', args.revision], env=env, check=True)
        live = Path('/opt/wcinema/current').resolve(strict=True)
        if not live.is_relative_to('/opt/wcinema'):
            raise RuntimeError('Unexpected active web release')
        (folder / 'node_modules').symlink_to(live / 'node_modules', target_is_directory=True)
        subprocess.run([str(NODE / 'node'), str(folder / 'audit.mjs'), '--snapshot', str(live), '--output', str(folder / 'report')], env=env, check=True)
        print('AUDIT_FINISHED', folder / 'report', flush=True)
        return
    # Refuse to stack multiple full-catalog jobs on a small production VPS.
    active = subprocess.check_output(['systemctl', 'list-units', '--state=activating,active', '--no-legend', 'wcinema-audit-*.service'], text=True)
    if active.strip():
        raise RuntimeError('An audit is already running; inspect systemctl status wcinema-audit-*')
    subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', args.revision, 'origin/feat/admin-moderation'], check=True)
    folder = Path(tempfile.mkdtemp(prefix='wcinema-audit.', dir='/root'))
    for source, name in [('deployment/start-vps-audit.py', 'worker.py'), ('deployment/audit-playback.mjs', 'audit.mjs'), ('deployment/update-profile-ui.py', 'update-web.py')]:
        data = subprocess.check_output(['git', '-C', str(REPO), 'show', args.revision + ':' + source])
        (folder / name).write_bytes(data)
    unit = 'wcinema-audit-' + time.strftime('%Y%m%d-%H%M%S')
    command = ['systemd-run', '--unit=' + unit, '--property=Nice=10', '--property=IOWeight=10',
               '--property=StandardOutput=append:' + str(folder / 'job.log'),
               '--property=StandardError=append:' + str(folder / 'job.log'),
               '/usr/bin/python3', '-u', str(folder / 'worker.py'), '--worker', '--revision', args.revision]
    if args.update_web:
        command.append('--update-web')
    subprocess.run(command, check=True)
    print('BACKGROUND_UNIT', unit, '\nJOB_LOG', folder / 'job.log', '\nREPORT_DIRECTORY', folder / 'report')
    print('The job continues after SSH disconnects. Parser services and files are untouched.')


if __name__ == '__main__':
    main()
