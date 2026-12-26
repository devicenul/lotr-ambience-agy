#!/usr/bin/env python3
"""
Stdlib-only GitHub Release watcher and atomic plugin updater for lotr-ambience.

Features:
- Queries GitHub Releases latest endpoint with ETag / If-None-Match (304 saves rate limit).
- Persists update cache atomically in ~/.gemini/config/lotr-ambience/update_cache.json.
- Enforces strict HTTPS allowlist on initial URL and all HTTP redirects.
- Streams downloads with 3x retry and a hard 30 MiB cap.
- Validates zip archives against Zip-Slip, absolute paths, symlinks, and missing plugin.json.
- Preserves user-added custom audio overrides in assets/audio/ not present in the release zip.
- Performs atomic directory swap with automatic rollback on failure.
"""

from __future__ import annotations

import json
import os
import posixpath
import re
import shutil
import stat
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable

GITHUB_REPO = "devicenul/lotr-ambience-agy"
PLUGIN_NAME = "lotr-ambience"
ASSET_NAME = "lotr-ambience.zip"
DEFAULT_CACHE_PATH = Path.home() / ".gemini" / "config" / PLUGIN_NAME / "update_cache.json"

ALLOWED_DOWNLOAD_HOSTS = frozenset(
    {
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    }
)

MAX_ZIP_BYTES = 30 * 1024 * 1024  # 30 MiB hard cap
MAX_EXTRACTED_BYTES = 96 * 1024 * 1024  # 96 MiB safety cap against zip bombs
REQUEST_TIMEOUT_SEC = 15
DOWNLOAD_TIMEOUT_SEC = 60
DOWNLOAD_RETRIES = 3
USER_AGENT = "lotr-ambience-updater/1.0"

_SEMVER_RE = re.compile(r"^\s*[vV]?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$")

DEFAULT_CACHE: dict[str, Any] = {
    "etag": None,
    "latestTag": None,
    "releaseUrl": None,
    "publishedAt": None,
    "assetUrl": None,
    "assetSize": None,
    "lastCheckedEpoch": None,
    "lastError": None,
}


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


def parse_semver(version: str | None) -> tuple[int, int, int]:
    if not version or not isinstance(version, str):
        raise ValueError(f"Invalid semver: {version!r}")
    m = _SEMVER_RE.match(version)
    if not m:
        raise ValueError(f"Invalid semver: {version!r}")
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)))


def is_newer_version(latest: str | None, installed: str | None) -> bool:
    try:
        return parse_semver(latest) > parse_semver(installed)
    except ValueError:
        return False


def normalize_tag_version(tag: str | None) -> str | None:
    if not tag or not isinstance(tag, str):
        return None
    try:
        major, minor, patch = parse_semver(tag)
        return f"{major}.{minor}.{patch}"
    except ValueError:
        return tag.strip().lstrip("vV") or None


def validate_release_url(url: Any) -> str | None:
    if not url or not isinstance(url, str):
        return None
    stripped = url.strip()
    if not stripped:
        return None
    try:
        parsed = urllib.parse.urlparse(stripped)
    except ValueError:
        return None
    if parsed.scheme.lower() != "https":
        return None
    if parsed.username or parsed.password:
        return None
    try:
        port = parsed.port
    except ValueError:
        return None
    if port not in (None, 443):
        return None
    if (parsed.hostname or "").lower() != "github.com":
        return None
    if not parsed.path.startswith("/"):
        return None
    return stripped


def validate_download_url(url: str) -> str:
    if not url or not isinstance(url, str):
        raise ValueError("Download URL is required")
    stripped = url.strip()
    parsed = urllib.parse.urlparse(stripped)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"Only HTTPS download URLs are allowed (got {parsed.scheme!r})")
    if parsed.username or parsed.password:
        raise ValueError("Credentials in download URL are not allowed")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in download URL: {exc}") from exc
    if port not in (None, 443):
        raise ValueError(f"Non-default port {port} is not allowed in download URL")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_DOWNLOAD_HOSTS:
        raise ValueError(
            f"Download host {host!r} is not in allowlist ({', '.join(sorted(ALLOWED_DOWNLOAD_HOSTS))})"
        )
    return stripped


class _AllowlistedRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        resolved = validate_download_url(urllib.parse.urljoin(req.full_url, newurl))
        return super().redirect_request(req, fp, code, msg, headers, resolved)


def _unlink_quietly(path: Path) -> None:
    try:
        if path.exists() or path.is_symlink():
            path.unlink()
    except OSError:
        pass


def _download_file(url: str, dest: Path, max_bytes: int = MAX_ZIP_BYTES) -> int:
    clean_url = validate_download_url(url)
    opener = urllib.request.build_opener(_AllowlistedRedirectHandler())
    last_exc: Exception | None = None

    for attempt in range(1, DOWNLOAD_RETRIES + 1):
        try:
            req = urllib.request.Request(
                clean_url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "application/octet-stream",
                },
                method="GET",
            )
            with opener.open(req, timeout=DOWNLOAD_TIMEOUT_SEC) as resp:
                final_url = resp.geturl()
                if final_url:
                    validate_download_url(final_url)

                cl_header = resp.headers.get("Content-Length")
                if cl_header:
                    try:
                        cl = int(cl_header)
                        if cl > max_bytes:
                            raise ValueError(
                                f"Asset size ({cl} bytes) exceeds hard limit ({max_bytes} bytes)"
                            )
                    except ValueError as exc:
                        if "hard limit" in str(exc):
                            raise

                total = 0
                with dest.open("wb") as out:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > max_bytes:
                            raise ValueError(
                                f"Downloaded size exceeded hard limit ({max_bytes} bytes)"
                            )
                        out.write(chunk)
                return total
        except ValueError:
            # Security or size limit errors are non-retryable
            _unlink_quietly(dest)
            raise
        except urllib.error.HTTPError as exc:
            _unlink_quietly(dest)
            if 400 <= exc.code < 500 and exc.code not in (408, 429):
                raise RuntimeError(
                    f"Failed to download update (HTTP {exc.code}: {exc.reason})"
                ) from exc
            last_exc = exc
            if attempt < DOWNLOAD_RETRIES:
                time.sleep(0.5 * (2 ** (attempt - 1)))
        except Exception as exc:
            last_exc = exc
            _unlink_quietly(dest)
            if attempt < DOWNLOAD_RETRIES:
                time.sleep(0.5 * (2 ** (attempt - 1)))

    raise RuntimeError(f"Failed to download update after {DOWNLOAD_RETRIES} attempts: {last_exc}")


def _validate_zip_member_name(name: str) -> str:
    if not name or "\x00" in name:
        raise ValueError(f"Invalid zip entry name: {name!r}")
    if name.startswith("/") or name.startswith("\\"):
        raise ValueError(f"Zip-Slip rejected (absolute path): {name!r}")
    if re.match(r"^[A-Za-z]:", name):
        raise ValueError(f"Zip-Slip rejected (drive letter): {name!r}")
    normalized = name.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if any(p == ".." for p in parts):
        raise ValueError(f"Zip-Slip rejected (parent traversal): {name!r}")
    return normalized


def validate_and_extract_zip(zip_path: Path, extract_root: Path) -> tuple[Path, dict[str, Any]]:
    """
    Validate a plugin zip archive and safely extract it into extract_root.
    Returns (extracted_plugin_dir, parsed_manifest).
    """
    extract_root = extract_root.resolve()
    extract_root.mkdir(parents=True, exist_ok=True)

    manifest_member = f"{PLUGIN_NAME}/plugin.json"
    manifest_data: dict[str, Any] | None = None
    total_extracted = 0

    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        if not infos:
            raise ValueError("Archive is empty")

        # Pass 1: validate every entry before writing anything
        seen_names: set[str] = set()
        for info in infos:
            norm = _validate_zip_member_name(info.filename)
            seen_names.add(norm)

            # Reject symlinks
            unix_mode = (info.external_attr >> 16) & 0o170000
            if stat.S_ISLNK(unix_mode):
                raise ValueError(f"Zip symlink entry rejected: {info.filename!r}")

            # Verify resolved target stays within extract_root
            target = (extract_root / posixpath.normpath(norm)).resolve()
            try:
                target.relative_to(extract_root)
            except ValueError as exc:
                raise ValueError(f"Zip-Slip rejected (escapes root): {info.filename!r}") from exc

            if not info.is_dir():
                total_extracted += info.file_size
                if total_extracted > MAX_EXTRACTED_BYTES:
                    raise ValueError(
                        f"Archive uncompressed size exceeds safety cap ({MAX_EXTRACTED_BYTES} bytes)"
                    )

        if manifest_member not in seen_names:
            raise ValueError(f"Archive is missing required manifest {manifest_member}")

        try:
            raw_manifest = zf.read(manifest_member).decode("utf-8")
            parsed = json.loads(raw_manifest)
        except Exception as exc:
            raise ValueError(f"Invalid {manifest_member}: {exc}") from exc

        if not isinstance(parsed, dict) or parsed.get("name") != PLUGIN_NAME:
            raise ValueError(f"Manifest name must be {PLUGIN_NAME!r}")
        if not str(parsed.get("version") or "").strip():
            raise ValueError("Manifest is missing a valid version")
        manifest_data = parsed

        # Pass 2: safely extract files
        for info in infos:
            norm = _validate_zip_member_name(info.filename)
            target = (extract_root / norm).resolve()
            target.relative_to(extract_root)

            if info.is_dir() or norm.endswith("/"):
                target.mkdir(parents=True, exist_ok=True)
                continue

            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst, length=65536)

            unix_perms = (info.external_attr >> 16) & 0o777
            if norm.endswith(".py") or (unix_perms & 0o111):
                os.chmod(target, 0o755)
            else:
                os.chmod(target, 0o644)

    extracted_dir = extract_root / PLUGIN_NAME
    if not extracted_dir.is_dir():
        raise ValueError(f"Extracted archive did not produce {PLUGIN_NAME}/ directory")
    return extracted_dir, manifest_data


def _normalize_path_no_follow(path: Path) -> Path:
    """Normalize parent symlinks without following a symlink at the final path component."""
    p = Path(path).expanduser()
    if p.parent == p:
        return p
    return p.parent.resolve() / p.name


def preserve_custom_audio_files(old_plugin_dir: Path, new_plugin_dir: Path) -> int:
    """
    Copy user-added custom audio files from old_plugin_dir/assets/audio/ into
    new_plugin_dir/assets/audio/ if they are not already present in the release.
    """
    old_audio = old_plugin_dir / "assets" / "audio"
    new_audio = new_plugin_dir / "assets" / "audio"
    if old_audio.is_symlink() or not old_audio.is_dir():
        return 0

    copied = 0
    for src in old_audio.rglob("*"):
        if src.is_symlink() or not src.is_file():
            continue
        rel = src.relative_to(old_audio)
        dst = new_audio / rel
        if dst.exists() or dst.is_symlink():
            continue
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            copied += 1
        except OSError as exc:
            print(
                f"[{PLUGIN_NAME}] Skipping custom audio {rel.as_posix()} due to collision/error: {exc}",
                file=sys.stderr,
            )
            continue
    return copied


def atomic_swap_dir(
    new_dir: Path,
    target_dir: Path,
    replace_fn: Callable[[Path, Path], None] | None = None,
) -> None:
    """
    Atomically swap target_dir with new_dir using a sibling backup and rollback on failure.
    `replace_fn` is injectable for failure/rollback testing.
    """
    do_replace = replace_fn or os.replace
    target_dir = _normalize_path_no_follow(target_dir)
    if target_dir.is_symlink():
        raise ValueError(f"Refusing to overwrite symlinked target directory: {target_dir}")
    new_dir = _normalize_path_no_follow(new_dir)
    if new_dir.is_symlink():
        raise ValueError(f"Refusing to swap symlinked staging directory: {new_dir}")
    bak_dir = target_dir.parent / f"{target_dir.name}.bak.{os.getpid()}"

    if bak_dir.is_symlink():
        bak_dir.unlink()
    elif bak_dir.exists():
        shutil.rmtree(bak_dir)

    had_target = target_dir.exists()
    moved_to_bak = False
    try:
        if had_target:
            do_replace(target_dir, bak_dir)
            moved_to_bak = True
        do_replace(new_dir, target_dir)
    except Exception:
        if moved_to_bak and bak_dir.exists() and not target_dir.exists():
            try:
                os.replace(bak_dir, target_dir)
            except OSError:
                pass
        raise
    else:
        if moved_to_bak and bak_dir.exists():
            shutil.rmtree(bak_dir, ignore_errors=True)


class ReleaseUpdater:
    def __init__(
        self,
        plugin_root: Path,
        cache_path: Path | None = None,
        repo: str = GITHUB_REPO,
    ) -> None:
        self.plugin_root = _normalize_path_no_follow(plugin_root)
        self.cache_path = (cache_path or DEFAULT_CACHE_PATH).resolve()
        self.repo = repo
        self.latest_release_url = f"https://api.github.com/repos/{self.repo}/releases/latest"
        self._lock = threading.RLock()
        self._check_lock = threading.Lock()
        self._checking = False
        self._pulling = False
        self._reload_required = False
        self._last_pulled_version: str | None = None
        self._cache: dict[str, Any] = self._load_cache()

    def _load_cache(self) -> dict[str, Any]:
        cache = dict(DEFAULT_CACHE)
        if self.cache_path.is_file():
            try:
                raw = json.loads(self.cache_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    for key in DEFAULT_CACHE:
                        if key in raw:
                            cache[key] = raw[key]
            except Exception:
                pass
        cache["releaseUrl"] = validate_release_url(cache.get("releaseUrl"))
        return cache

    def _save_cache(self) -> None:
        atomic_write_json(self.cache_path, self._cache)

    def get_installed_version(self) -> str:
        manifest = self.plugin_root / "plugin.json"
        try:
            data = json.loads(manifest.read_text(encoding="utf-8"))
            ver = str(data.get("version") or "").strip()
            if ver:
                return ver
        except Exception:
            pass
        return "0.0.0"

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            installed = self.get_installed_version()
            latest_tag = self._cache.get("latestTag")
            latest_ver = normalize_tag_version(latest_tag)
            asset_url = self._cache.get("assetUrl")
            asset_available = bool(asset_url)
            update_available = (
                asset_available
                and is_newer_version(latest_tag, installed)
                and not (
                    self._reload_required
                    and self._last_pulled_version is not None
                    and not is_newer_version(latest_tag, self._last_pulled_version)
                )
            )
            return {
                "installedVersion": installed,
                "latestTag": latest_tag,
                "latestVersion": latest_ver,
                "updateAvailable": update_available,
                "assetAvailable": asset_available,
                "releaseUrl": validate_release_url(self._cache.get("releaseUrl")),
                "publishedAt": self._cache.get("publishedAt"),
                "assetUrl": asset_url,
                "assetSize": self._cache.get("assetSize"),
                "lastCheckedEpoch": self._cache.get("lastCheckedEpoch"),
                "lastError": self._cache.get("lastError"),
                "reloadRequired": self._reload_required,
                "lastPulledVersion": self._last_pulled_version,
                "checking": self._checking,
                "pulling": self._pulling,
            }

    def is_check_due(self, interval_hours: int, now: float | None = None) -> bool:
        if interval_hours <= 0:
            return False
        with self._lock:
            last = self._cache.get("lastCheckedEpoch")
            if not isinstance(last, (int, float)):
                return True
            cur = time.time() if now is None else now
            return (cur - float(last)) >= (interval_hours * 3600)

    def check_for_updates(
        self,
        force: bool = False,
        interval_hours: int = 12,
        opener: Callable[..., Any] | None = None,
    ) -> dict[str, Any]:
        with self._check_lock:
            with self._lock:
                if not force and not self.is_check_due(interval_hours):
                    return self.get_status()
                self._checking = True
                cached_etag = self._cache.get("etag")

            try:
                headers = {
                    "Accept": "application/vnd.github+json",
                    "User-Agent": USER_AGENT,
                }
                if cached_etag and isinstance(cached_etag, str):
                    headers["If-None-Match"] = cached_etag

                req = urllib.request.Request(self.latest_release_url, headers=headers, method="GET")
                open_fn = opener or urllib.request.urlopen
                now = time.time()

                try:
                    with open_fn(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
                        body = resp.read().decode("utf-8")
                        etag = resp.headers.get("ETag") if hasattr(resp, "headers") else None
                        data = json.loads(body)

                    if not isinstance(data, dict):
                        raise ValueError("Unexpected GitHub API response format")

                    tag_name = str(data.get("tag_name") or "").strip() or None
                    release_url = validate_release_url(data.get("html_url"))
                    published_at = str(data.get("published_at") or "").strip() or None

                    asset_url: str | None = None
                    asset_size: int | None = None
                    assets = data.get("assets")
                    if isinstance(assets, list):
                        for asset in assets:
                            if isinstance(asset, dict) and asset.get("name") == ASSET_NAME:
                                dl = str(asset.get("browser_download_url") or "").strip()
                                if dl:
                                    asset_url = dl
                                if isinstance(asset.get("size"), int):
                                    asset_size = asset["size"]
                                break

                    with self._lock:
                        if etag:
                            self._cache["etag"] = etag
                        self._cache["latestTag"] = tag_name
                        self._cache["releaseUrl"] = release_url
                        self._cache["publishedAt"] = published_at
                        self._cache["assetUrl"] = asset_url
                        self._cache["assetSize"] = asset_size
                        self._cache["lastCheckedEpoch"] = now
                        self._cache["lastError"] = None
                        self._save_cache()

                except urllib.error.HTTPError as exc:
                    if exc.code == 304:
                        with self._lock:
                            self._cache["lastCheckedEpoch"] = now
                            self._cache["lastError"] = None
                            self._save_cache()
                    else:
                        with self._lock:
                            self._cache["lastCheckedEpoch"] = now
                            self._cache["lastError"] = f"HTTP {exc.code}: {exc.reason}"
                            self._save_cache()
                except Exception as exc:
                    with self._lock:
                        self._cache["lastCheckedEpoch"] = now
                        self._cache["lastError"] = str(exc)
                        self._save_cache()
            finally:
                with self._lock:
                    self._checking = False

        return self.get_status()

    def pull_update(
        self,
        target_dir: Path | None = None,
        asset_url: str | None = None,
        local_zip_path: Path | None = None,
    ) -> dict[str, Any]:
        """
        Download (or use local_zip_path for testing), validate, extract, preserve
        custom audio files, and atomically swap the plugin directory.
        """
        raw_target = target_dir if target_dir is not None else self.plugin_root
        target = _normalize_path_no_follow(raw_target)
        if target.is_symlink():
            raise ValueError(f"Refusing to overwrite symlinked plugin directory: {target}")

        with self._lock:
            if self._pulling:
                raise RuntimeError("An update pull is already in progress")
            self._pulling = True

        previous_version = self.get_installed_version()
        staging_root: Path | None = None
        new_sibling: Path | None = None

        try:
            staging_root = Path(
                tempfile.mkdtemp(prefix=f".{PLUGIN_NAME}.staging.", dir=str(target.parent))
            )
            zip_file = staging_root / ASSET_NAME

            if local_zip_path is not None:
                src_zip = Path(local_zip_path).resolve()
                if src_zip.stat().st_size > MAX_ZIP_BYTES:
                    raise ValueError(f"Zip exceeds hard limit ({MAX_ZIP_BYTES} bytes)")
                shutil.copy2(src_zip, zip_file)
            else:
                url = asset_url
                if not url:
                    with self._lock:
                        url = self._cache.get("assetUrl")
                if not url:
                    self.check_for_updates(force=True)
                    with self._lock:
                        url = self._cache.get("assetUrl")
                if not url:
                    raise RuntimeError(
                        f"No release asset {ASSET_NAME!r} URL found in latest GitHub release"
                    )
                _download_file(url, zip_file, max_bytes=MAX_ZIP_BYTES)

            extract_dir = staging_root / "extracted"
            extracted_plugin_dir, manifest = validate_and_extract_zip(zip_file, extract_dir)
            new_version = str(manifest.get("version") or "").strip()

            preserved_count = preserve_custom_audio_files(target, extracted_plugin_dir)

            new_sibling = target.parent / f"{target.name}.new.{os.getpid()}"
            if new_sibling.exists():
                shutil.rmtree(new_sibling)
            os.replace(extracted_plugin_dir, new_sibling)

            atomic_swap_dir(new_sibling, target)
            new_sibling = None  # ownership transferred to target

            with self._lock:
                self._last_pulled_version = new_version
                self._reload_required = True
                self._cache["lastError"] = None
                self._save_cache()

            return {
                "ok": True,
                "previousVersion": previous_version,
                "installedVersion": new_version,
                "reloadRequired": True,
                "preservedCustomAudioCount": preserved_count,
                "updates": self.get_status(),
            }
        finally:
            if new_sibling is not None and new_sibling.exists():
                shutil.rmtree(new_sibling, ignore_errors=True)
            if staging_root is not None and staging_root.exists():
                shutil.rmtree(staging_root, ignore_errors=True)
            with self._lock:
                self._pulling = False
