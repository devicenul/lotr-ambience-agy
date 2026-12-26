#!/usr/bin/env python3
"""
Zero-dependency Python 3 MCP server for Middle-earth Ambience (lotr-ambience).

Speaks MCP JSON-RPC 2.0 over stdio (newline-delimited JSON), serves the
Middle-earth Ambience MCP App UI at ui://lotr-ambience/app.html, persists
user preferences atomically in ${PLUGIN_DATA}/prefs.json, syncs with
lotr-theme-rotator's state.json, and scans optional drop-in audio overrides
in assets/audio/<variantId>/.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

try:
    from updater import ReleaseUpdater
except ImportError:
    from .updater import ReleaseUpdater  # type: ignore[no-redef]

SERVER_NAME = "lotr-ambience"
DEFAULT_PROTOCOL_VERSION = "2024-11-05"
APP_URI = "ui://lotr-ambience/app.html"
APP_MIME = "text/html;profile=mcp-app"
OVERRIDES_CACHE_TTL_SEC = 30.0


def _load_plugin_version(plugin_root: Path) -> str:
    manifest = plugin_root / "plugin.json"
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        version = str(data.get("version") or "").strip()
        if version:
            return version
    except Exception:
        pass
    return "1.1.0"


SERVER_VERSION = _load_plugin_version(Path(__file__).resolve().parent.parent)

MAX_CLIP_BYTES = 700 * 1024  # 700 KiB raw -> < 1 MiB base64
ALLOWED_AUDIO_EXTS = (".opus", ".mp3", ".wav")
AUDIO_MIME_BY_EXT = {
    ".opus": "audio/ogg; codecs=opus",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
}

REALMS: list[dict[str, Any]] = [
    {"id": "mordor", "name": "Mordor Plains", "darkOnly": True, "modes": ["dark"]},
    {"id": "shire", "name": "The Shire", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "hobbit-hole", "name": "Hobbit Hole", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "rivendell", "name": "Rivendell", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "minas-tirith", "name": "Minas Tirith", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "lothlorien", "name": "Lothlórien", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "moria", "name": "Mines of Moria", "darkOnly": True, "modes": ["dark"]},
    {"id": "grey-havens", "name": "The Grey Havens", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "isengard", "name": "Isengard", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "edoras", "name": "Edoras", "darkOnly": False, "modes": ["light", "dark"]},
    {"id": "argonath", "name": "The Argonath", "darkOnly": False, "modes": ["light", "dark"]},
]

REALM_MAP: dict[str, dict[str, Any]] = {r["id"]: r for r in REALMS}
VALID_REALMS = tuple(r["id"] for r in REALMS)

VALID_VARIANTS: tuple[str, ...] = (
    "mordor-dark",
    "shire-light",
    "shire-dark",
    "hobbit-hole-light",
    "hobbit-hole-dark",
    "rivendell-light",
    "rivendell-dark",
    "minas-tirith-light",
    "minas-tirith-dark",
    "lothlorien-light",
    "lothlorien-dark",
    "moria-dark",
    "grey-havens-light",
    "grey-havens-dark",
    "isengard-light",
    "isengard-dark",
    "edoras-light",
    "edoras-dark",
    "argonath-light",
    "argonath-dark",
)
VALID_VARIANT_SET = set(VALID_VARIANTS)

# Map any LOTR theme ID, pluginDir, or alias to its canonical realm ID
REALM_ALIASES: dict[str, str] = {
    "mordor": "mordor",
    "mordor-dark": "mordor",
    "mordor-light": "mordor",
    "mordor-plains": "mordor",
    "shire": "shire",
    "the-shire": "shire",
    "shire-light": "shire",
    "shire-dark": "shire",
    "hobbit-hole": "hobbit-hole",
    "hobbit-hole-light": "hobbit-hole",
    "hobbit-hole-dark": "hobbit-hole",
    "bag-end": "hobbit-hole",
    "rivendell": "rivendell",
    "rivendell-light": "rivendell",
    "rivendell-dark": "rivendell",
    "minas-tirith": "minas-tirith",
    "minas-tirith-light": "minas-tirith",
    "minas-tirith-dark": "minas-tirith",
    "lothlorien": "lothlorien",
    "lothlorien-light": "lothlorien",
    "lothlorien-dark": "lothlorien",
    "moria": "moria",
    "moria-dark": "moria",
    "moria-light": "moria",
    "mines-of-moria": "moria",
    "grey-havens": "grey-havens",
    "grey-havens-light": "grey-havens",
    "grey-havens-dark": "grey-havens",
    "isengard": "isengard",
    "isengard-light": "isengard",
    "isengard-dark": "isengard",
    "edoras": "edoras",
    "edoras-theme": "edoras",
    "edoras-light": "edoras",
    "edoras-dark": "edoras",
    "rohan": "edoras",
    "meduseld": "edoras",
    "argonath": "argonath",
    "the-argonath": "argonath",
    "argonath-theme": "argonath",
    "argonath-light": "argonath",
    "argonath-dark": "argonath",
}

PREFS_SCHEMA_VERSION = 1
VALID_UPDATE_INTERVALS = (0, 12, 24)

DEFAULT_PREFS: dict[str, Any] = {
    "schemaVersion": PREFS_SCHEMA_VERSION,
    "mode": "auto",
    "manualRealm": "shire",
    "dayNightOverride": "auto",
    "masterVolume": 0.25,
    "bedVolume": 0.65,
    "sfxVolume": 0.75,
    "vignetteVolume": 0.60,
    "vignettesEnabled": True,
    "vignetteIntervalMin": 4.0,
    "vignetteIntervalMax": 8.0,
    "muted": False,
    "updateCheckIntervalHours": 12,
}


def _migrate_prefs_v0_to_v1(data: dict[str, Any]) -> dict[str, Any]:
    out = dict(data)
    if "updateCheckIntervalHours" not in out:
        out["updateCheckIntervalHours"] = DEFAULT_PREFS["updateCheckIntervalHours"]
    return out


PREFS_MIGRATIONS: dict[int, Callable[[dict[str, Any]], dict[str, Any]]] = {
    0: _migrate_prefs_v0_to_v1,
}


def migrate_prefs_dict(
    data: dict[str, Any],
    backup_path: Path | None = None,
) -> tuple[dict[str, Any], bool]:
    """
    Migrate a preferences dict up to PREFS_SCHEMA_VERSION.
    - If ver < PREFS_SCHEMA_VERSION: backs up backup_path to prefs.v<ver>.bak,
      runs PREFS_MIGRATIONS[v] sequentially, stamps schemaVersion, returns (migrated, True).
    - If ver > PREFS_SCHEMA_VERSION: preserves all keys without clobbering (forward-compatible
      downgrade safety), returns (copy, False).
    - If ver == PREFS_SCHEMA_VERSION: returns (copy, False).
    """
    raw_ver = data.get("schemaVersion", 0)
    if isinstance(raw_ver, bool) or not isinstance(raw_ver, int) or raw_ver < 0:
        ver = 0
    else:
        ver = raw_ver

    if ver > PREFS_SCHEMA_VERSION:
        # Forward-compatible downgrade safety: preserve unknown keys & higher schemaVersion
        return (dict(data), False)

    if ver == PREFS_SCHEMA_VERSION:
        return (dict(data), False)

    if backup_path is not None and backup_path.is_file():
        bak = backup_path.parent / f"{backup_path.stem}.v{ver}.bak"
        try:
            shutil.copy2(backup_path, bak)
        except OSError as exc:
            print(f"[{SERVER_NAME}] Warning: failed to write backup {bak}: {exc}", file=sys.stderr)

    migrated = dict(data)
    for v in range(ver, PREFS_SCHEMA_VERSION):
        fn = PREFS_MIGRATIONS.get(v)
        if fn is not None:
            migrated = fn(migrated)

    migrated["schemaVersion"] = PREFS_SCHEMA_VERSION
    return (migrated, True)


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def clamp_float(value: Any, lo: float, hi: float, default: float) -> float:
    try:
        v = float(value)
        if v != v:  # NaN
            return default
        return round(max(lo, min(hi, v)), 4)
    except (TypeError, ValueError):
        return default


def resolve_realm_from_token(token: str | None) -> str | None:
    if not token or not isinstance(token, str):
        return None
    norm = token.strip().lower().replace("_", "-").replace(" ", "-")
    if norm in REALM_ALIASES:
        return REALM_ALIASES[norm]
    # Substring fallback for keys like "the-shire/shire-light" or "lotr-themes/rivendell-dark"
    if "/" in norm:
        parts = [p for p in norm.split("/") if p]
        for part in reversed(parts):
            if part in REALM_ALIASES:
                return REALM_ALIASES[part]
    for alias, realm in REALM_ALIASES.items():
        if alias in norm:
            return realm
    return None


def resolve_variant(realm_id: str, preferred_mode: str) -> str:
    realm = REALM_MAP.get(realm_id) or REALM_MAP["shire"]
    mode = "light" if preferred_mode == "light" else "dark"
    if realm["darkOnly"]:
        mode = "dark"
    variant = f"{realm['id']}-{mode}"
    return variant if variant in VALID_VARIANT_SET else "shire-dark"


def map_rotator_slot_to_variant(slot: dict[str, Any] | None, fallback_mode: str) -> dict[str, Any] | None:
    if not isinstance(slot, dict):
        return None
    theme_id = str(slot.get("id") or "").strip().lower()
    plugin_dir = str(slot.get("pluginDir") or "").strip().lower()
    key = str(slot.get("key") or "").strip().lower()
    slot_mode = str(slot.get("mode") or fallback_mode or "dark").strip().lower()
    mode = "light" if slot_mode == "light" else "dark"

    # Direct match on exact variant ID first
    if theme_id in VALID_VARIANT_SET:
        realm_id = REALM_ALIASES.get(theme_id, "shire")
        variant_id = theme_id
    else:
        realm_id = (
            resolve_realm_from_token(theme_id)
            or resolve_realm_from_token(plugin_dir)
            or resolve_realm_from_token(key)
        )
        if not realm_id:
            return None
        variant_id = resolve_variant(realm_id, mode)

    return {
        "realm": realm_id,
        "variantId": variant_id,
        "mode": "light" if variant_id.endswith("-light") else "dark",
        "sourceId": slot.get("id"),
        "sourcePluginDir": slot.get("pluginDir"),
        "sourceLabel": slot.get("label") or REALM_MAP[realm_id]["name"],
        "swatches": slot.get("swatches") if isinstance(slot.get("swatches"), list) else [],
    }


def sanitize_prefs(raw: dict[str, Any] | None) -> dict[str, Any]:
    p = dict(DEFAULT_PREFS)
    if not isinstance(raw, dict):
        return p

    # Preserve unknown keys for forward-compatible downgrade safety
    for k, v in raw.items():
        if k not in DEFAULT_PREFS:
            p[k] = v

    # Preserve higher schemaVersion if present; reject bool, non-int, and negative ints
    raw_ver = raw.get("schemaVersion")
    if (
        not isinstance(raw_ver, bool)
        and isinstance(raw_ver, int)
        and raw_ver > PREFS_SCHEMA_VERSION
    ):
        p["schemaVersion"] = raw_ver
    else:
        p["schemaVersion"] = PREFS_SCHEMA_VERSION

    if raw.get("mode") in ("auto", "manual"):
        p["mode"] = raw["mode"]

    if "manualRealm" in raw:
        resolved = resolve_realm_from_token(str(raw["manualRealm"]))
        if resolved:
            p["manualRealm"] = resolved

    if raw.get("dayNightOverride") in ("auto", "light", "dark"):
        p["dayNightOverride"] = raw["dayNightOverride"]

    if "masterVolume" in raw:
        p["masterVolume"] = clamp_float(raw["masterVolume"], 0.0, 1.0, p["masterVolume"])
    if "bedVolume" in raw:
        p["bedVolume"] = clamp_float(raw["bedVolume"], 0.0, 1.0, p["bedVolume"])
    if "sfxVolume" in raw:
        p["sfxVolume"] = clamp_float(raw["sfxVolume"], 0.0, 1.0, p["sfxVolume"])
    if "vignetteVolume" in raw:
        p["vignetteVolume"] = clamp_float(raw["vignetteVolume"], 0.0, 1.0, p["vignetteVolume"])

    if "vignettesEnabled" in raw and isinstance(raw["vignettesEnabled"], bool):
        p["vignettesEnabled"] = raw["vignettesEnabled"]

    if "vignetteIntervalMin" in raw:
        p["vignetteIntervalMin"] = clamp_float(raw["vignetteIntervalMin"], 0.5, 60.0, p["vignetteIntervalMin"])
    if "vignetteIntervalMax" in raw:
        p["vignetteIntervalMax"] = clamp_float(raw["vignetteIntervalMax"], 0.5, 120.0, p["vignetteIntervalMax"])
    if p["vignetteIntervalMax"] < p["vignetteIntervalMin"]:
        p["vignetteIntervalMax"] = p["vignetteIntervalMin"]

    if "muted" in raw and isinstance(raw["muted"], bool):
        p["muted"] = raw["muted"]

    if "updateCheckIntervalHours" in raw and not isinstance(raw["updateCheckIntervalHours"], bool):
        try:
            iv = int(raw["updateCheckIntervalHours"])
            if iv in VALID_UPDATE_INTERVALS:
                p["updateCheckIntervalHours"] = iv
        except (TypeError, ValueError):
            pass

    return p


class AmbienceEngine:
    def __init__(
        self,
        plugin_root: Path,
        data_dir: Path,
        rotator_state_path: Path | None = None,
        update_cache_path: Path | None = None,
        enable_background_updates: bool = True,
    ) -> None:
        self.plugin_root = plugin_root.resolve()
        self.data_dir = data_dir.resolve()
        self.prefs_path = self.data_dir / "prefs.json"
        self.audio_dir = self.plugin_root / "assets" / "audio"
        self.rotator_state_path = (
            rotator_state_path.resolve()
            if rotator_state_path is not None
            else (self.data_dir.parent / "lotr-theme-rotator" / "state.json").resolve()
        )
        self.lock = threading.RLock()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.prefs: dict[str, Any] = self.load_prefs()
        self._rotator_cache_key: tuple[int, int, int] | None = None
        self._rotator_cache_val: dict[str, Any] | None = None
        self._overrides_cache_at: float = 0.0
        self._overrides_cache_val: dict[str, Any] | None = None
        self.updater = ReleaseUpdater(
            plugin_root=self.plugin_root,
            cache_path=update_cache_path,
        )
        self._stop_event = threading.Event()
        self._update_thread: threading.Thread | None = None
        if enable_background_updates and os.environ.get("LOTR_AMBIENCE_DISABLE_BG_UPDATES") != "1":
            self._start_update_watcher()

    def _start_update_watcher(self) -> None:
        def _watch() -> None:
            # Brief non-blocking delay so startup stdio handshake completes first
            if self._stop_event.wait(2.0):
                return
            while not self._stop_event.is_set():
                try:
                    with self.lock:
                        interval = int(self.prefs.get("updateCheckIntervalHours", 12))
                    if interval > 0 and self.updater.is_check_due(interval):
                        self.updater.check_for_updates(force=False, interval_hours=interval)
                except Exception as exc:
                    print(f"[{SERVER_NAME}] Background update check failed: {exc}", file=sys.stderr)
                # Wake every 15 minutes to re-evaluate interval due time
                self._stop_event.wait(900.0)

        t = threading.Thread(target=_watch, name="lotr-ambience-update-watcher", daemon=True)
        t.start()
        self._update_thread = t

    def stop(self) -> None:
        self._stop_event.set()

    def load_prefs(self) -> dict[str, Any]:
        if self.prefs_path.exists():
            try:
                raw = json.loads(self.prefs_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    migrated, did_migrate = migrate_prefs_dict(raw, backup_path=self.prefs_path)
                    prefs = sanitize_prefs(migrated)
                    if did_migrate:
                        atomic_write_json(self.prefs_path, prefs)
                    return prefs
                print(
                    f"[{SERVER_NAME}] Unexpected JSON format in {self.prefs_path}; using in-memory defaults without overwriting",
                    file=sys.stderr,
                )
                return dict(DEFAULT_PREFS)
            except Exception as exc:
                print(f"[{SERVER_NAME}] Failed to read {self.prefs_path}: {exc}", file=sys.stderr)
                return dict(DEFAULT_PREFS)
        prefs = dict(DEFAULT_PREFS)
        atomic_write_json(self.prefs_path, prefs)
        return prefs

    def _load_prefs(self) -> dict[str, Any]:
        return self.load_prefs()

    def _save_prefs(self) -> None:
        atomic_write_json(self.prefs_path, self.prefs)

    def read_rotator_state(self) -> dict[str, Any]:
        info: dict[str, Any] = {
            "available": False,
            "path": str(self.rotator_state_path),
            "dark": None,
            "light": None,
            "lastRotatedAt": None,
            "stepCounter": None,
        }
        if not self.rotator_state_path.is_file():
            self._rotator_cache_key = None
            self._rotator_cache_val = None
            return info
        try:
            st = self.rotator_state_path.stat()
            cache_key = (st.st_ino, st.st_mtime_ns, st.st_size)
            if cache_key == self._rotator_cache_key and self._rotator_cache_val is not None:
                return dict(self._rotator_cache_val)

            raw = json.loads(self.rotator_state_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return info
            dark_mapped = map_rotator_slot_to_variant(raw.get("dark"), "dark")
            light_mapped = map_rotator_slot_to_variant(raw.get("light"), "light")
            info["available"] = bool(dark_mapped or light_mapped)
            info["dark"] = dark_mapped
            info["light"] = light_mapped
            info["lastRotatedAt"] = raw.get("lastRotatedAt")
            info["stepCounter"] = raw.get("stepCounter")
            if "linkedMode" in raw:
                info["linkedMode"] = bool(raw.get("linkedMode"))
            if "paused" in raw:
                info["paused"] = bool(raw.get("paused"))
            self._rotator_cache_key = cache_key
            self._rotator_cache_val = dict(info)
        except Exception as exc:
            print(f"[{SERVER_NAME}] Failed to read rotator state: {exc}", file=sys.stderr)
        return info

    def scan_audio_overrides(self, force: bool = False) -> dict[str, Any]:
        """Scan assets/audio/<variantId>/ for optional .opus/.mp3/.wav overrides (cached 30s)."""
        now_mono = time.monotonic()
        if (
            not force
            and self._overrides_cache_val is not None
            and (now_mono - self._overrides_cache_at) < OVERRIDES_CACHE_TTL_SEC
        ):
            return self._overrides_cache_val

        overrides: dict[str, Any] = {}
        if not self.audio_dir.is_dir():
            self._overrides_cache_at = now_mono
            self._overrides_cache_val = overrides
            return overrides

        ext_priority = {ext: idx for idx, ext in enumerate(ALLOWED_AUDIO_EXTS)}

        for variant_id in VALID_VARIANTS:
            vdir = self.audio_dir / variant_id
            if not vdir.is_dir():
                continue

            entry: dict[str, Any] = {"sfx": {}}

            # Check bed.<ext>
            for ext in ALLOWED_AUDIO_EXTS:
                candidate = vdir / f"bed{ext}"
                if candidate.is_file() and candidate.stat().st_size <= MAX_CLIP_BYTES:
                    entry["bed"] = f"{variant_id}/{candidate.name}"
                    break

            # Check vignette.<ext>, vignette-*.<ext>, and vignettes/*.<ext>
            vignette_by_stem: dict[str, tuple[int, str]] = {}
            for f in sorted(vdir.iterdir(), key=lambda p: p.name.lower()):
                if not f.is_file():
                    continue
                ext = f.suffix.lower()
                if ext not in ext_priority:
                    continue
                stem = f.stem.lower()
                if stem != "vignette" and not stem.startswith("vignette-"):
                    continue
                if f.stat().st_size > MAX_CLIP_BYTES:
                    continue
                prio = ext_priority[ext]
                key = f"root/{stem}"
                if key not in vignette_by_stem or prio < vignette_by_stem[key][0]:
                    vignette_by_stem[key] = (prio, f"{variant_id}/{f.name}")

            vig_dir = vdir / "vignettes"
            if vig_dir.is_dir():
                for f in sorted(vig_dir.iterdir(), key=lambda p: p.name.lower()):
                    if not f.is_file():
                        continue
                    ext = f.suffix.lower()
                    if ext not in ext_priority:
                        continue
                    if f.stat().st_size > MAX_CLIP_BYTES:
                        continue
                    prio = ext_priority[ext]
                    key = f"sub/{f.stem.lower()}"
                    if key not in vignette_by_stem or prio < vignette_by_stem[key][0]:
                        vignette_by_stem[key] = (prio, f"{variant_id}/vignettes/{f.name}")

            if vignette_by_stem:
                # Ensure primary 'vignette.<ext>' is first if present
                ordered_keys = sorted(
                    vignette_by_stem.keys(),
                    key=lambda k: (0 if k == "root/vignette" else 1, k),
                )
                vig_paths = [vignette_by_stem[k][1] for k in ordered_keys]
                entry["vignette"] = vig_paths[0]
                entry["vignettes"] = vig_paths

            # Check sfx/<soundId>.<ext>
            sfx_dir = vdir / "sfx"
            if sfx_dir.is_dir():
                best_by_stem: dict[str, tuple[int, str]] = {}
                for f in sorted(sfx_dir.iterdir(), key=lambda p: p.name.lower()):
                    if not f.is_file():
                        continue
                    ext = f.suffix.lower()
                    if ext not in ext_priority:
                        continue
                    if f.stat().st_size > MAX_CLIP_BYTES:
                        continue
                    prio = ext_priority[ext]
                    stem = f.stem.lower()
                    if stem not in best_by_stem or prio < best_by_stem[stem][0]:
                        best_by_stem[stem] = (prio, f"{variant_id}/sfx/{f.name}")
                for stem, (_, rel_path) in best_by_stem.items():
                    entry["sfx"][stem] = rel_path

            if entry.get("bed") or entry.get("vignette") or entry["sfx"]:
                overrides[variant_id] = entry

        self._overrides_cache_at = now_mono
        self._overrides_cache_val = overrides
        return overrides

    def get_audio_clip(self, clip_path: str) -> dict[str, Any]:
        """Safely read an override audio clip from assets/audio/ and return base64."""
        if not clip_path or not isinstance(clip_path, str):
            raise ValueError("clipPath is required")

        norm = clip_path.strip().lstrip("/")
        audio_root = self.audio_dir.resolve()
        target = (audio_root / norm).resolve()

        try:
            rel = target.relative_to(audio_root)
        except ValueError as exc:
            raise ValueError("clipPath escapes assets/audio/") from exc

        if target.suffix.lower() not in AUDIO_MIME_BY_EXT:
            raise ValueError(f"Unsupported audio format: {target.suffix}")

        if not target.is_file():
            raise FileNotFoundError(f"Audio clip not found: {rel.as_posix()}")

        raw = target.read_bytes()
        if len(raw) > MAX_CLIP_BYTES:
            raise ValueError(f"Audio clip exceeds {MAX_CLIP_BYTES} byte limit ({len(raw)} bytes)")

        return {
            "clipPath": rel.as_posix(),
            "mimeType": AUDIO_MIME_BY_EXT[target.suffix.lower()],
            "byteLength": len(raw),
            "base64": base64.b64encode(raw).decode("ascii"),
        }

    def resolve_active(self, host_theme: str | None = None) -> dict[str, Any]:
        rotator = self.read_rotator_state()
        effective_mode = (
            self.prefs["dayNightOverride"]
            if self.prefs["dayNightOverride"] in ("light", "dark")
            else ("light" if host_theme == "light" else "dark")
        )

        source = "manual"
        synced = False
        if self.prefs["mode"] == "auto" and rotator["available"]:
            slot = rotator.get(effective_mode) or rotator.get("dark") or rotator.get("light")
            if slot:
                realm_id = slot["realm"]
                if self.prefs["dayNightOverride"] == "auto" and slot.get("variantId") in VALID_VARIANT_SET:
                    variant_id = slot["variantId"]
                else:
                    variant_id = resolve_variant(realm_id, effective_mode)
                source = "rotator"
                synced = True
            else:
                realm_id = self.prefs["manualRealm"]
                variant_id = resolve_variant(realm_id, effective_mode)
        else:
            realm_id = self.prefs["manualRealm"]
            variant_id = resolve_variant(realm_id, effective_mode)

        realm_info = REALM_MAP[realm_id]
        resolved_mode = "light" if variant_id.endswith("-light") else "dark"

        return {
            "variantId": variant_id,
            "realm": realm_id,
            "realmName": realm_info["name"],
            "darkOnly": realm_info["darkOnly"],
            "mode": resolved_mode,
            "source": source,
            "syncedWithRotator": synced,
        }

    def update_prefs(self, patch: dict[str, Any], host_theme: str | None = None) -> dict[str, Any]:
        with self.lock:
            merged = dict(self.prefs)

            # Convenience alias from set_ambience: `realm` -> `manualRealm`
            if "realm" in patch and patch["realm"] is not None:
                resolved = resolve_realm_from_token(str(patch["realm"]))
                if not resolved:
                    raise ValueError(
                        f"Unknown realm: {patch['realm']}. Valid realms: {', '.join(VALID_REALMS)}"
                    )
                merged["manualRealm"] = resolved
                if "mode" not in patch or patch["mode"] is None:
                    merged["mode"] = "manual"

            for key in DEFAULT_PREFS:
                if key == "schemaVersion":
                    continue
                if key in patch and patch[key] is not None:
                    merged[key] = patch[key]

            self.prefs = sanitize_prefs(merged)
            self._save_prefs()
            return self.get_payload(host_theme=host_theme)

    def get_payload(self, host_theme: str | None = None) -> dict[str, Any]:
        with self.lock:
            rotator = self.read_rotator_state()
            resolved = self.resolve_active(host_theme=host_theme)
            overrides = self.scan_audio_overrides()
            updates = self.updater.get_status()
            return {
                "prefs": dict(self.prefs),
                "resolved": resolved,
                "rotator": rotator,
                "realms": REALMS,
                "overrides": overrides,
                "updates": updates,
                "serverTimeEpoch": time.time(),
            }

    def check_updates(self, force: bool = False) -> dict[str, Any]:
        with self.lock:
            interval = int(self.prefs.get("updateCheckIntervalHours", 12))
        return self.updater.check_for_updates(force=force, interval_hours=interval)

    def pull_update(self) -> dict[str, Any]:
        res = self.updater.pull_update()
        with self.lock:
            self._overrides_cache_val = None
            self._overrides_cache_at = 0.0
        return res

    def format_summary_text(self, payload: dict[str, Any]) -> str:
        prefs = payload["prefs"]
        res = payload["resolved"]
        sync_label = "Synced with Theme Rotator" if res["syncedWithRotator"] else "Manual"
        mute_label = "Muted" if prefs["muted"] else f"Active ({int(round(prefs['masterVolume'] * 100))}% master)"
        vig_label = (
            f"On (every {prefs['vignetteIntervalMin']:.0f}–{prefs['vignetteIntervalMax']:.0f}m)"
            if prefs["vignettesEnabled"]
            else "Off"
        )
        return (
            f"Middle-earth Ambience — {res['realmName']} ({res['mode'].title()})\n"
            f"• Variant: {res['variantId']} | Source: {sync_label}\n"
            f"• Status: {mute_label} | Musical Vignettes: {vig_label}"
        )


class StdioMCPServer:
    def __init__(self, engine: AmbienceEngine) -> None:
        self.engine = engine
        self._write_lock = threading.Lock()

    def _send(self, msg: dict[str, Any]) -> None:
        line = json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._write_lock:
            sys.stdout.write(line)
            sys.stdout.flush()

    def _send_result(self, req_id: Any, result: dict[str, Any]) -> None:
        self._send({"jsonrpc": "2.0", "id": req_id, "result": result})

    def _send_error(self, req_id: Any, code: int, message: str) -> None:
        self._send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": code, "message": message},
            }
        )

    def _read_app_html(self) -> str:
        override = os.environ.get("AMBIENCE_APP_HTML")
        html_path = Path(override) if override else (self.engine.plugin_root / "ui" / "app.html")
        if not html_path.is_file():
            raise FileNotFoundError(f"UI HTML not found at {html_path}")
        return html_path.read_text(encoding="utf-8")

    def _tools_list(self) -> list[dict[str, Any]]:
        prefs_props = {
            "mode": {
                "type": "string",
                "enum": ["auto", "manual"],
                "description": "Follow lotr-theme-rotator automatically ('auto') or pick a realm manually ('manual').",
            },
            "manualRealm": {
                "type": "string",
                "enum": list(VALID_REALMS),
                "description": "Manual Middle-earth realm ID.",
            },
            "dayNightOverride": {
                "type": "string",
                "enum": ["auto", "light", "dark"],
                "description": "Day/Night mode override ('auto' follows Antigravity Light/Dark theme).",
            },
            "masterVolume": {
                "type": "number",
                "minimum": 0.0,
                "maximum": 1.0,
                "description": "Master volume (0.0 to 1.0; default 0.25 for subtle background listening).",
            },
            "bedVolume": {
                "type": "number",
                "minimum": 0.0,
                "maximum": 1.0,
                "description": "Continuous air/room bed volume (0.0 to 1.0).",
            },
            "sfxVolume": {
                "type": "number",
                "minimum": 0.0,
                "maximum": 1.0,
                "description": "Randomized environmental SFX volume (0.0 to 1.0).",
            },
            "vignetteVolume": {
                "type": "number",
                "minimum": 0.0,
                "maximum": 1.0,
                "description": "Rare musical vignette volume (0.0 to 1.0).",
            },
            "vignettesEnabled": {
                "type": "boolean",
                "description": "Enable or disable rare 15–20s procedural musical vignettes.",
            },
            "vignetteIntervalMin": {
                "type": "number",
                "minimum": 0.5,
                "maximum": 60.0,
                "description": "Minimum minutes between musical vignettes.",
            },
            "vignetteIntervalMax": {
                "type": "number",
                "minimum": 0.5,
                "maximum": 120.0,
                "description": "Maximum minutes between musical vignettes.",
            },
            "muted": {
                "type": "boolean",
                "description": "Mute or unmute ambience playback.",
            },
            "updateCheckIntervalHours": {
                "type": "integer",
                "enum": list(VALID_UPDATE_INTERVALS),
                "description": "Auto-check cadence in hours: 0 (Off), 12 (2x/day), or 24 (Daily).",
            },
            "hostTheme": {
                "type": "string",
                "enum": ["light", "dark"],
                "description": "Optional current host Light/Dark theme for accurate variant resolution.",
            },
        }

        return [
            {
                "name": "open_ambience",
                "title": "Middle-earth Ambience",
                "description": "Open the interactive Middle-earth Ambience soundscape mixer and realm player.",
                "inputSchema": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
                "_meta": {
                    "ui": {"resourceUri": APP_URI},
                    "com.google.antigravity/ui": {
                        "entrypoints": [
                            {
                                "type": "aux_pane",
                                "title": "Ambience",
                                "hideFloatingComposer": True,
                            },
                            {
                                "type": "global",
                                "title": "Ambience",
                            },
                        ]
                    },
                },
            },
            {
                "name": "set_ambience",
                "title": "Set Middle-earth Ambience",
                "description": "Configure Middle-earth Ambience realm, auto/manual sync mode, day/night override, mute state, master volume, or musical vignettes.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "realm": {
                            "type": "string",
                            "enum": list(VALID_REALMS),
                            "description": "Select a Middle-earth realm (automatically switches to manual mode unless mode='auto' is passed).",
                        },
                        "mode": {
                            "type": "string",
                            "enum": ["auto", "manual"],
                            "description": "Sync mode: 'auto' (follow Theme Rotator) or 'manual'.",
                        },
                        "dayNightOverride": {
                            "type": "string",
                            "enum": ["auto", "light", "dark"],
                            "description": "Day/Night override ('auto', 'light', or 'dark').",
                        },
                        "muted": {
                            "type": "boolean",
                            "description": "Mute or unmute ambience.",
                        },
                        "masterVolume": {
                            "type": "number",
                            "minimum": 0.0,
                            "maximum": 1.0,
                            "description": "Master volume (0.0 to 1.0; default 0.25).",
                        },
                        "bedVolume": prefs_props["bedVolume"],
                        "sfxVolume": prefs_props["sfxVolume"],
                        "vignetteVolume": prefs_props["vignetteVolume"],
                        "vignettesEnabled": {
                            "type": "boolean",
                            "description": "Enable or disable rare musical vignettes.",
                        },
                        "vignetteIntervalMin": prefs_props["vignetteIntervalMin"],
                        "vignetteIntervalMax": prefs_props["vignetteIntervalMax"],
                        "updateCheckIntervalHours": prefs_props["updateCheckIntervalHours"],
                    },
                    "additionalProperties": False,
                },
            },
            {
                "name": "get_ambience_status",
                "title": "Get Ambience Status",
                "description": "Return the currently resolved Middle-earth soundscape, rotator sync state, and mixer settings.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "hostTheme": {
                            "type": "string",
                            "enum": ["light", "dark"],
                            "description": "Optional current host theme ('light' or 'dark').",
                        }
                    },
                    "additionalProperties": False,
                },
            },
            {
                "name": "app_get_state",
                "title": "Get Ambience State (App)",
                "description": "Fetch current preferences, rotator sync state, and audio override inventory.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "hostTheme": {
                            "type": "string",
                            "enum": ["light", "dark"],
                        }
                    },
                    "additionalProperties": False,
                },
                "_meta": {"ui": {"visibility": ["app"]}},
            },
            {
                "name": "app_update_prefs",
                "title": "Update Ambience Preferences (App)",
                "description": "Persist updated ambience preferences from the UI.",
                "inputSchema": {
                    "type": "object",
                    "properties": prefs_props,
                    "additionalProperties": False,
                },
                "_meta": {"ui": {"visibility": ["app"]}},
            },
            {
                "name": "app_get_audio_clip",
                "title": "Load Override Audio Clip (App)",
                "description": "Load a drop-in audio override clip from assets/audio/ as base64.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "clipPath": {
                            "type": "string",
                            "description": "Relative path inside assets/audio/ (e.g. 'rivendell-light/vignette.opus').",
                        }
                    },
                    "required": ["clipPath"],
                    "additionalProperties": False,
                },
                "_meta": {"ui": {"visibility": ["app"]}},
            },
            {
                "name": "check_for_updates",
                "title": "Check for Ambience Updates",
                "description": "Check GitHub Releases for a newer version of Middle-earth Ambience (uses ETag caching).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "force": {
                            "type": "boolean",
                            "description": "If true, bypass the auto-check interval and query GitHub Releases immediately.",
                        }
                    },
                    "additionalProperties": False,
                },
            },
            {
                "name": "pull_plugin_update",
                "title": "Pull Ambience Plugin Update",
                "description": "Safely download, validate, and atomically install the latest Middle-earth Ambience release.",
                "inputSchema": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
            },
            {
                "name": "app_check_updates",
                "title": "Check for Updates (App)",
                "description": "Trigger an update check from the Ambience UI and return updated state.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "force": {"type": "boolean"},
                        "hostTheme": {"type": "string", "enum": ["light", "dark"]},
                    },
                    "additionalProperties": False,
                },
                "_meta": {"ui": {"visibility": ["app"]}},
            },
            {
                "name": "app_pull_update",
                "title": "Pull Plugin Update (App)",
                "description": "Download and atomically apply the latest plugin release from the Ambience UI.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "hostTheme": {"type": "string", "enum": ["light", "dark"]},
                    },
                    "additionalProperties": False,
                },
                "_meta": {"ui": {"visibility": ["app"]}},
            },
        ]

    def _call_tool(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(args, dict):
            args = {}
        host_theme = args.get("hostTheme") if args.get("hostTheme") in ("light", "dark") else None

        if name in ("open_ambience", "get_ambience_status", "app_get_state"):
            payload = self.engine.get_payload(host_theme=host_theme)
            return {
                "content": [{"type": "text", "text": self.engine.format_summary_text(payload)}],
                "structuredContent": payload,
            }

        if name in ("set_ambience", "app_update_prefs"):
            payload = self.engine.update_prefs(args, host_theme=host_theme)
            return {
                "content": [{"type": "text", "text": self.engine.format_summary_text(payload)}],
                "structuredContent": payload,
            }

        if name == "app_get_audio_clip":
            clip = self.engine.get_audio_clip(str(args.get("clipPath") or ""))
            return {
                "content": [
                    {
                        "type": "text",
                        "text": f"Loaded audio clip {clip['clipPath']} ({clip['byteLength']} bytes)",
                    }
                ],
                "structuredContent": clip,
            }

        if name == "check_for_updates":
            force = bool(args.get("force", False))
            status = self.engine.check_updates(force=force)
            if status.get("lastError"):
                summary = f"Update check failed: {status['lastError']}"
            elif status.get("updateAvailable"):
                summary = (
                    f"Update available: {status.get('latestTag')} "
                    f"(installed v{status.get('installedVersion')})."
                )
            else:
                summary = f"Middle-earth Ambience v{status.get('installedVersion')} is up to date."
            return {
                "content": [{"type": "text", "text": summary}],
                "structuredContent": status,
            }

        if name == "pull_plugin_update":
            res = self.engine.pull_update()
            summary = (
                f"Updated Middle-earth Ambience from v{res['previousVersion']} to "
                f"v{res['installedVersion']}. Reload Antigravity plugins to activate."
            )
            return {
                "content": [{"type": "text", "text": summary}],
                "structuredContent": res,
            }

        if name == "app_check_updates":
            force = bool(args.get("force", True))
            self.engine.check_updates(force=force)
            payload = self.engine.get_payload(host_theme=host_theme)
            return {
                "content": [{"type": "text", "text": self.engine.format_summary_text(payload)}],
                "structuredContent": payload,
            }

        if name == "app_pull_update":
            res = self.engine.pull_update()
            payload = self.engine.get_payload(host_theme=host_theme)
            payload["pullResult"] = {
                "ok": res["ok"],
                "previousVersion": res["previousVersion"],
                "installedVersion": res["installedVersion"],
                "reloadRequired": res["reloadRequired"],
                "preservedCustomAudioCount": res["preservedCustomAudioCount"],
            }
            return {
                "content": [
                    {
                        "type": "text",
                        "text": f"Updated to v{res['installedVersion']}. Reload Antigravity plugins to activate.",
                    }
                ],
                "structuredContent": payload,
            }

        return {
            "content": [{"type": "text", "text": f"Unknown tool: {name}"}],
            "isError": True,
        }

    def handle_request(self, msg: dict[str, Any]) -> None:
        method = msg.get("method")
        req_id = msg.get("id")
        params = msg.get("params") or {}

        # Notifications have no id and expect no reply.
        if req_id is None:
            return

        try:
            if method == "initialize":
                client_proto = params.get("protocolVersion") or DEFAULT_PROTOCOL_VERSION
                self._send_result(
                    req_id,
                    {
                        "protocolVersion": client_proto,
                        "serverInfo": {
                            "name": SERVER_NAME,
                            "version": SERVER_VERSION,
                        },
                        "capabilities": {
                            "tools": {"listChanged": False},
                            "resources": {"listChanged": False},
                        },
                    },
                )
            elif method == "ping":
                self._send_result(req_id, {})
            elif method == "tools/list":
                self._send_result(req_id, {"tools": self._tools_list()})
            elif method == "tools/call":
                tool_name = str(params.get("name") or "")
                tool_args = params.get("arguments") or {}
                try:
                    result = self._call_tool(tool_name, tool_args)
                except Exception as exc:
                    result = {
                        "content": [{"type": "text", "text": f"Error: {exc}"}],
                        "isError": True,
                    }
                self._send_result(req_id, result)
            elif method == "resources/list":
                self._send_result(
                    req_id,
                    {
                        "resources": [
                            {
                                "uri": APP_URI,
                                "name": "Middle-earth Ambience UI",
                                "description": "Interactive Middle-earth Ambience soundscape mixer and player",
                                "mimeType": APP_MIME,
                                "_meta": {"ui": {"prefersBorder": False}},
                            }
                        ]
                    },
                )
            elif method == "resources/read":
                uri = str(params.get("uri") or "")
                if uri != APP_URI:
                    self._send_error(req_id, -32002, f"Unknown resource URI: {uri}")
                    return
                html = self._read_app_html()
                self._send_result(
                    req_id,
                    {
                        "contents": [
                            {
                                "uri": APP_URI,
                                "mimeType": APP_MIME,
                                "text": html,
                                "_meta": {"ui": {"prefersBorder": False}},
                            }
                        ]
                    },
                )
            else:
                self._send_error(req_id, -32601, f"Method not found: {method}")
        except Exception as exc:
            self._send_error(req_id, -32603, f"Internal error: {exc}")

    def serve_forever(self) -> None:
        try:
            for raw_line in sys.stdin:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError as exc:
                    self._send_error(None, -32700, f"Parse error: {exc}")
                    continue
                if isinstance(msg, dict):
                    self.handle_request(msg)
        finally:
            self.engine.stop()


def main() -> int:
    default_root = Path(__file__).resolve().parent.parent
    default_data = Path.home() / ".gemini" / "antigravity" / "plugin_data" / SERVER_NAME

    parser = argparse.ArgumentParser(description="Middle-earth Ambience MCP Server")
    parser.add_argument("--plugin-root", default=str(default_root))
    parser.add_argument("--data-dir", default=str(default_data))
    parser.add_argument("--rotator-state", default=None)
    parser.add_argument("--update-cache", default=None)
    parser.add_argument("--no-background-updates", action="store_true")
    args = parser.parse_args()

    plugin_root = Path(str(default_root) if "${" in args.plugin_root else args.plugin_root)
    data_dir = Path(str(default_data) if "${" in args.data_dir else args.data_dir)
    rotator_state = Path(args.rotator_state) if args.rotator_state else None
    update_cache = Path(args.update_cache) if args.update_cache else None

    engine = AmbienceEngine(
        plugin_root=plugin_root,
        data_dir=data_dir,
        rotator_state_path=rotator_state,
        update_cache_path=update_cache,
        enable_background_updates=not args.no_background_updates,
    )
    server = StdioMCPServer(engine)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
