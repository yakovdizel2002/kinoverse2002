"""Normalize read/traverse permissions only for files owned by Pillow's wheel.

Run with the API virtual environment's Python. No application/user data or
unrelated packages are modified, and no package verification is disabled.
"""
import importlib.metadata
import os
import stat
import sys
from pathlib import Path


def repair(prefix, distribution):
    prefix = Path(prefix).resolve()
    site = Path(distribution.locate_file("")).resolve()
    if not site.is_relative_to(prefix):
        raise RuntimeError("Pillow is outside the expected virtual environment")
    changed = 0
    for entry in distribution.files or []:
        path = Path(distribution.locate_file(entry)).resolve()
        if not path.is_relative_to(prefix):
            raise RuntimeError("Unexpected Pillow-owned path")
        if not path.is_file():
            continue
        before = stat.S_IMODE(path.stat().st_mode)
        mode = 0o755 if before & 0o111 else 0o644
        if before != mode:
            path.chmod(mode); changed += 1
        if path.is_relative_to(site):
            parent = path.parent
            while parent != site:
                if stat.S_IMODE(parent.stat().st_mode) != 0o755:
                    parent.chmod(0o755); changed += 1
                parent = parent.parent
    return changed


if __name__ == "__main__":
    distribution = importlib.metadata.distribution("Pillow")
    count = repair(sys.prefix, distribution)
    print("PILLOW_PACKAGE_PERMISSIONS_READY", distribution.version, "corrected", count)
