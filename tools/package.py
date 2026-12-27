#!/usr/bin/env python3
"""Package lotr-ambience plugin into dist/lotr-ambience.zip."""

from __future__ import annotations

import os
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
OUT_ZIP = DIST_DIR / "lotr-ambience.zip"

EXCLUDED_DIRS = {
    ".git",
    ".github",
    "dist",
    "ui-src",
    "node_modules",
    "__pycache__",
    "tests",
    "tools",
}

EXCLUDED_FILES = {
    ".DS_Store",
    ".gitignore",
}


def should_include(rel_path: Path) -> bool:
    for part in rel_path.parts[:-1]:
        if part in EXCLUDED_DIRS:
            return False
    if rel_path.name in EXCLUDED_FILES or rel_path.suffix == ".pyc":
        return False
    return True


def main() -> int:
    app_html = ROOT / "ui" / "app.html"
    if not app_html.is_file():
        print(f"ERROR: {app_html} is missing. Build the UI first.", file=sys.stderr)
        return 1

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    if OUT_ZIP.exists():
        OUT_ZIP.unlink()

    included: list[Path] = []
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT)
        if should_include(rel):
            included.append(rel)

    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel in included:
            full = ROOT / rel
            arcname = f"lotr-ambience/{rel.as_posix()}"
            info = zipfile.ZipInfo(arcname)
            info.date_time = (2026, 1, 1, 0, 0, 0)
            info.compress_type = zipfile.ZIP_DEFLATED
            mode = 0o755 if rel.as_posix().endswith((".py", ".mjs")) else 0o644
            info.external_attr = (mode & 0xFFFF) << 16
            zf.writestr(info, full.read_bytes())

    size_kib = OUT_ZIP.stat().st_size / 1024.0
    print(f"Packaged {OUT_ZIP} ({len(included)} files, {size_kib:.1f} KiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
