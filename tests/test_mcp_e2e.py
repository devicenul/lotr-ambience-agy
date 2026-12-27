#!/usr/bin/env python3
"""End-to-end automated tests for lotr-ambience MCP server, sync, overrides, and zip package."""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER_SCRIPT = ROOT / "server" / "ambience_mcp.py"
DIST_ZIP = ROOT / "dist" / "lotr-ambience.zip"
REAL_ROTATOR_STATE = Path(
    "/storage/emulated/10/AntiGravity/.gemini/antigravity/plugin_data/lotr-theme-rotator/state.json"
)


class MCPClient:
    def __init__(self, args: list[str]) -> None:
        self.proc = subprocess.Popen(
            [sys.executable, str(SERVER_SCRIPT), *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        self._id = 0

    def request(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        msg = {"jsonrpc": "2.0", "id": self._id, "method": method}
        if params is not None:
            msg["params"] = params
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        assert line, f"Server exited prematurely on {method}; stderr={self.proc.stderr.read() if self.proc.stderr else ''}"
        return json.loads(line)

    def close(self) -> None:
        if self.proc.stdin:
            self.proc.stdin.close()
        self.proc.wait(timeout=5)


def test_mcp_protocol_and_tools() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        data_dir = tmp_path / "data"
        rotator_state = tmp_path / "rotator_state.json"
        rotator_state.write_text(
            json.dumps(
                {
                    "dark": {
                        "key": "isengard/isengard-dark",
                        "id": "isengard-dark",
                        "label": "Isengard",
                        "pluginDir": "isengard",
                        "mode": "dark",
                    },
                    "light": {
                        "key": "the-shire/shire-light",
                        "id": "shire-light",
                        "label": "The Shire",
                        "pluginDir": "the-shire",
                        "mode": "light",
                    },
                    "stepCounter": 7,
                }
            ),
            encoding="utf-8",
        )

        client = MCPClient(
            [
                "--plugin-root",
                str(ROOT),
                "--data-dir",
                str(data_dir),
                "--rotator-state",
                str(rotator_state),
                "--update-cache",
                str(tmp_path / "update_cache.json"),
                "--no-background-updates",
            ]
        )
        try:
            # 1. initialize
            init = client.request("initialize", {"protocolVersion": "2024-11-05"})
            assert "result" in init
            caps = init["result"]["capabilities"]
            assert "tools" in caps and "resources" in caps
            assert init["result"]["serverInfo"]["name"] == "lotr-ambience"
            plugin_manifest = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
            assert init["result"]["serverInfo"]["version"] == plugin_manifest["version"]

            # 2. ping
            ping = client.request("ping")
            assert ping["result"] == {}

            # 3. tools/list
            tools_res = client.request("tools/list")
            tools = {t["name"]: t for t in tools_res["result"]["tools"]}
            for expected in (
                "open_ambience",
                "set_ambience",
                "get_ambience_status",
                "check_for_updates",
                "pull_plugin_update",
                "app_get_state",
                "app_update_prefs",
                "app_get_audio_clip",
                "app_check_updates",
                "app_pull_update",
            ):
                assert expected in tools, f"Missing tool {expected}"

            open_meta = tools["open_ambience"]["_meta"]
            assert open_meta["ui"]["resourceUri"] == "ui://lotr-ambience/app.html"
            eps = open_meta["com.google.antigravity/ui"]["entrypoints"]
            assert any(e["type"] == "aux_pane" and e.get("hideFloatingComposer") is True for e in eps)
            assert any(e["type"] == "global" for e in eps)

            for app_only in (
                "app_get_state",
                "app_update_prefs",
                "app_get_audio_clip",
                "app_check_updates",
                "app_pull_update",
            ):
                assert tools[app_only]["_meta"]["ui"]["visibility"] == ["app"]

            set_props = tools["set_ambience"]["inputSchema"]["properties"]
            for field in (
                "bedVolume",
                "sfxVolume",
                "vignetteVolume",
                "vignetteIntervalMin",
                "vignetteIntervalMax",
                "updateCheckIntervalHours",
            ):
                assert field in set_props, f"Missing {field} in set_ambience schema"

            # 4. resources/list & resources/read
            res_list = client.request("resources/list")
            resources = res_list["result"]["resources"]
            assert len(resources) == 1
            assert resources[0]["uri"] == "ui://lotr-ambience/app.html"
            assert resources[0]["mimeType"] == "text/html;profile=mcp-app"
            assert resources[0]["_meta"]["ui"]["prefersBorder"] is False

            res_read = client.request("resources/read", {"uri": "ui://lotr-ambience/app.html"})
            html = res_read["result"]["contents"][0]["text"]
            assert "<!DOCTYPE html>" in html
            assert len(html.encode("utf-8")) < 10 * 1024 * 1024
            assert "Middle-earth Ambience" in html

            # 5. open_ambience with {}
            open_call = client.request("tools/call", {"name": "open_ambience", "arguments": {}})
            sc = open_call["result"]["structuredContent"]
            assert sc["prefs"]["mode"] == "auto"
            assert sc["prefs"]["masterVolume"] == 0.25
            assert sc["prefs"]["schemaVersion"] == 1
            assert sc["prefs"]["updateCheckIntervalHours"] == 12
            assert sc["resolved"]["syncedWithRotator"] is True
            assert sc["resolved"]["variantId"] == "isengard-dark"
            assert "updates" in sc
            assert sc["updates"]["installedVersion"] == plugin_manifest["version"]

            # Light host theme resolves to shire-light from rotator
            light_state = client.request(
                "tools/call",
                {"name": "app_get_state", "arguments": {"hostTheme": "light"}},
            )["result"]["structuredContent"]
            assert light_state["resolved"]["variantId"] == "shire-light"

            # 6. set_ambience switches to manual realm & persists full mixer/cadence prefs
            set_res = client.request(
                "tools/call",
                {
                    "name": "set_ambience",
                    "arguments": {
                        "realm": "rivendell",
                        "dayNightOverride": "light",
                        "masterVolume": 0.35,
                        "bedVolume": 0.55,
                        "sfxVolume": 0.7,
                        "vignetteVolume": 0.5,
                        "vignettesEnabled": True,
                        "vignetteIntervalMin": 2.0,
                        "vignetteIntervalMax": 4.0,
                        "muted": False,
                    },
                },
            )["result"]["structuredContent"]
            assert set_res["prefs"]["mode"] == "manual"
            assert set_res["resolved"]["variantId"] == "rivendell-light"
            assert set_res["prefs"]["masterVolume"] == 0.35
            assert set_res["prefs"]["bedVolume"] == 0.55
            assert set_res["prefs"]["sfxVolume"] == 0.7
            assert set_res["prefs"]["vignetteVolume"] == 0.5
            assert set_res["prefs"]["vignetteIntervalMin"] == 2.0
            assert set_res["prefs"]["vignetteIntervalMax"] == 4.0

            # 7. app_update_prefs
            upd = client.request(
                "tools/call",
                {
                    "name": "app_update_prefs",
                    "arguments": {
                        "bedVolume": 0.5,
                        "sfxVolume": 0.8,
                        "muted": True,
                        "updateCheckIntervalHours": 24,
                    },
                },
            )["result"]["structuredContent"]
            assert upd["prefs"]["bedVolume"] == 0.5
            assert upd["prefs"]["sfxVolume"] == 0.8
            assert upd["prefs"]["muted"] is True
            assert upd["prefs"]["updateCheckIntervalHours"] == 24

            # 8. check_for_updates (offline via interval=0, does not hit network)
            client.request(
                "tools/call",
                {"name": "app_update_prefs", "arguments": {"updateCheckIntervalHours": 0}},
            )
            chk = client.request(
                "tools/call",
                {"name": "check_for_updates", "arguments": {"force": False}},
            )["result"]["structuredContent"]
            assert chk["installedVersion"] == plugin_manifest["version"]
            assert chk["updateAvailable"] is False

            # Verify prefs.json written atomically on disk
            saved = json.loads((data_dir / "prefs.json").read_text(encoding="utf-8"))
            assert saved["manualRealm"] == "rivendell"
            assert saved["muted"] is True
            assert saved["schemaVersion"] == 1
            assert saved["updateCheckIntervalHours"] == 0
        finally:
            client.close()

    print("PASS: MCP protocol, UI resource, tools, rotator sync, and atomic prefs persistence")


def test_all_20_variant_mappings_and_real_rotator() -> None:
    sys.path.insert(0, str(ROOT / "server"))
    import ambience_mcp as mod  # type: ignore

    assert len(mod.REALMS) == 11, f"Expected 11 realms, got {len(mod.REALMS)}"
    assert len(mod.VALID_VARIANTS) == 20, f"Expected 20 variants, got {len(mod.VALID_VARIANTS)}"

    cases = [
        ({"id": "mordor-dark", "pluginDir": "mordor-plains", "mode": "dark"}, "dark", "mordor-dark"),
        ({"id": "mordor-plains", "pluginDir": "mordor-plains", "mode": "light"}, "light", "mordor-dark"),
        ({"id": "shire-light", "pluginDir": "the-shire", "mode": "light"}, "light", "shire-light"),
        ({"id": "shire-dark", "pluginDir": "the-shire", "mode": "dark"}, "dark", "shire-dark"),
        ({"id": "hobbit-hole-light", "pluginDir": "hobbit-hole", "mode": "light"}, "light", "hobbit-hole-light"),
        ({"id": "hobbit-hole-dark", "pluginDir": "hobbit-hole", "mode": "dark"}, "dark", "hobbit-hole-dark"),
        ({"id": "rivendell-light", "pluginDir": "rivendell", "mode": "light"}, "light", "rivendell-light"),
        ({"id": "rivendell-dark", "pluginDir": "rivendell", "mode": "dark"}, "dark", "rivendell-dark"),
        ({"id": "minas-tirith-light", "pluginDir": "minas-tirith", "mode": "light"}, "light", "minas-tirith-light"),
        ({"id": "minas-tirith-dark", "pluginDir": "minas-tirith", "mode": "dark"}, "dark", "minas-tirith-dark"),
        ({"id": "lothlorien-light", "pluginDir": "lothlorien", "mode": "light"}, "light", "lothlorien-light"),
        ({"id": "lothlorien-dark", "pluginDir": "lothlorien", "mode": "dark"}, "dark", "lothlorien-dark"),
        ({"id": "moria-dark", "pluginDir": "moria", "mode": "dark"}, "dark", "moria-dark"),
        ({"id": "moria", "pluginDir": "moria", "mode": "light"}, "light", "moria-dark"),
        ({"id": "grey-havens-light", "pluginDir": "grey-havens", "mode": "light"}, "light", "grey-havens-light"),
        ({"id": "grey-havens-dark", "pluginDir": "grey-havens", "mode": "dark"}, "dark", "grey-havens-dark"),
        ({"id": "isengard-light", "pluginDir": "isengard", "mode": "light"}, "light", "isengard-light"),
        ({"id": "isengard-dark", "pluginDir": "isengard", "mode": "dark"}, "dark", "isengard-dark"),
        ({"id": "edoras-light", "pluginDir": "edoras-theme", "mode": "light"}, "light", "edoras-light"),
        ({"id": "edoras-dark", "pluginDir": "edoras-theme", "mode": "dark"}, "dark", "edoras-dark"),
        ({"id": "edoras", "pluginDir": "edoras-theme", "mode": "light"}, "light", "edoras-light"),
        ({"id": "argonath-light", "pluginDir": "argonath-theme", "mode": "light"}, "light", "argonath-light"),
        ({"id": "argonath-dark", "pluginDir": "argonath-theme", "mode": "dark"}, "dark", "argonath-dark"),
        ({"id": "argonath", "pluginDir": "argonath-theme", "mode": "dark"}, "dark", "argonath-dark"),
        ({"id": "meduseld", "pluginDir": "edoras-theme", "mode": "light"}, "light", "edoras-light"),
        ({"id": "bag-end", "pluginDir": "hobbit-hole", "mode": "dark"}, "dark", "hobbit-hole-dark"),
    ]
    seen_variants = set()
    for slot, fallback_mode, expected in cases:
        mapped = mod.map_rotator_slot_to_variant(slot, fallback_mode)
        assert mapped is not None and mapped["variantId"] == expected, f"Expected {expected}, got {mapped}"
        seen_variants.add(mapped["variantId"])

    assert seen_variants == set(mod.VALID_VARIANTS), f"Missing variants: {set(mod.VALID_VARIANTS) - seen_variants}"

    # Verify reading real lotr-theme-rotator state.json on this machine if present
    if REAL_ROTATOR_STATE.is_file():
        with tempfile.TemporaryDirectory() as tmp:
            engine = mod.AmbienceEngine(
                plugin_root=ROOT,
                data_dir=Path(tmp),
                rotator_state_path=REAL_ROTATOR_STATE,
            )
            rot = engine.read_rotator_state()
            assert rot["available"] is True, f"Real rotator state did not map cleanly: {rot}"
            assert rot["dark"] is not None and rot["dark"]["variantId"] in mod.VALID_VARIANT_SET
            print(
                f"PASS: Real lotr-theme-rotator state synced "
                f"(dark={rot['dark']['variantId']}, light={(rot['light'] or {}).get('variantId')})"
            )

    print("PASS: All 20 Middle-earth variant mappings across 11 realms verified")


def test_override_scanner_and_clip_security() -> None:
    sys.path.insert(0, str(ROOT / "server"))
    import ambience_mcp as mod  # type: ignore

    with tempfile.TemporaryDirectory() as tmp:
        fake_root = Path(tmp) / "plugin"
        audio_dir = fake_root / "assets" / "audio" / "rivendell-light"
        (audio_dir / "sfx").mkdir(parents=True)
        (audio_dir / "vignettes").mkdir(parents=True)
        (audio_dir / "vignette.opus").write_bytes(b"OggS-fake-opus-data")
        (audio_dir / "vignette-2.mp3").write_bytes(b"ID3-fake-mp3-2")
        (audio_dir / "vignettes" / "alt-theme.mp3").write_bytes(b"ID3-fake-mp3-alt")
        (audio_dir / "sfx" / "waterfalls.wav").write_bytes(b"RIFF-fake-wav")

        engine = mod.AmbienceEngine(plugin_root=fake_root, data_dir=Path(tmp) / "data")
        overrides = engine.scan_audio_overrides()
        assert overrides["rivendell-light"]["vignette"] == "rivendell-light/vignette.opus"
        assert overrides["rivendell-light"]["vignettes"] == [
            "rivendell-light/vignette.opus",
            "rivendell-light/vignette-2.mp3",
            "rivendell-light/vignettes/alt-theme.mp3",
        ]
        assert overrides["rivendell-light"]["sfx"]["waterfalls"] == "rivendell-light/sfx/waterfalls.wav"

        clip = engine.get_audio_clip("rivendell-light/vignette.opus")
        assert base64.b64decode(clip["base64"]) == b"OggS-fake-opus-data"
        assert clip["mimeType"] == "audio/ogg; codecs=opus"

        # Path traversal must be rejected
        try:
            engine.get_audio_clip("../../plugin.json")
            raise AssertionError("Path traversal should have been blocked")
        except ValueError:
            pass

    print("PASS: Override scanner and path-safe app_get_audio_clip verified")


def test_dist_zip() -> None:
    assert DIST_ZIP.is_file(), f"Missing {DIST_ZIP}"
    with zipfile.ZipFile(DIST_ZIP, "r") as zf:
        names = set(zf.namelist())
        for req in (
            "lotr-ambience/plugin.json",
            "lotr-ambience/mcp_config.json",
            "lotr-ambience/assets/logo.svg",
            "lotr-ambience/server/launch_mcp.mjs",
            "lotr-ambience/server/ambience_mcp.py",
            "lotr-ambience/server/updater.py",
            "lotr-ambience/ui/app.html",
            "lotr-ambience/assets/audio/README.md",
        ):
            assert req in names, f"Missing {req} in {DIST_ZIP}"
        for bad_prefix in ("ui-src/", "node_modules/", ".git/", "tests/", "__pycache__/"):
            assert not any(n.startswith(bad_prefix) or f"/{bad_prefix}" in n for n in names), (
                f"Forbidden path {bad_prefix} found in {DIST_ZIP}"
            )
        vignettes = [n for n in names if n.startswith("lotr-ambience/assets/audio/") and n.endswith("/vignette.mp3")]
        expected_vignettes = len(list((ROOT / "assets" / "audio").glob("*/vignette.mp3")))
        assert len(vignettes) == expected_vignettes and expected_vignettes in (16, 20), (
            f"Expected {expected_vignettes} Lyria 4 vignettes in zip, found {len(vignettes)}"
        )
        manifest = json.loads(zf.read("lotr-ambience/plugin.json").decode("utf-8"))
        assert manifest["name"] == "lotr-ambience"
        assert manifest["displayName"] == "Middle-earth Ambience"
        assert manifest.get("logo") == "assets/logo.svg"
    print(f"PASS: dist/lotr-ambience.zip verified ({len(names)} files, {len(vignettes)} Lyria 4 vignettes, {DIST_ZIP.stat().st_size / 1024:.1f} KiB)")


def test_rotator_linked_mode_honors_slot_variant() -> None:
    sys.path.insert(0, str(ROOT / "server"))
    import ambience_mcp as mod  # type: ignore

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        rotator_state = tmp_path / "rotator_state.json"
        # Simulate Linked Mode where both dark and light slots hold a Light theme (shire-light)
        rotator_state.write_text(
            json.dumps(
                {
                    "linkedMode": True,
                    "dark": {
                        "key": "the-shire/shire-light",
                        "id": "shire-light",
                        "label": "The Shire (Light)",
                        "pluginDir": "the-shire",
                        "mode": "light",
                    },
                    "light": {
                        "key": "the-shire/shire-light",
                        "id": "shire-light",
                        "label": "The Shire (Light)",
                        "pluginDir": "the-shire",
                        "mode": "light",
                    },
                }
            ),
            encoding="utf-8",
        )
        engine = mod.AmbienceEngine(
            plugin_root=ROOT,
            data_dir=tmp_path / "data",
            rotator_state_path=rotator_state,
        )
        # In dayNightOverride='auto', hostTheme='dark' must honor slot['variantId'] ('shire-light')
        res_auto = engine.resolve_active(host_theme="dark")
        assert res_auto["variantId"] == "shire-light", f"Expected shire-light, got {res_auto}"
        assert res_auto["mode"] == "light"

        # Explicitly forcing dayNightOverride='dark' overrides to 'shire-dark'
        engine.update_prefs({"dayNightOverride": "dark"}, host_theme="dark")
        res_forced = engine.resolve_active(host_theme="dark")
        assert res_forced["variantId"] == "shire-dark", f"Expected shire-dark, got {res_forced}"
        assert res_forced["mode"] == "dark"

    print("PASS: Rotator Linked Mode honors slot['variantId'] in auto mode and respects explicit override")


def test_prefs_schema_migration_and_downgrade_safety() -> None:
    sys.path.insert(0, str(ROOT / "server"))
    import ambience_mcp as mod  # type: ignore

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)

        # 1. v0 -> v1 migration creates prefs.v0.bak and stamps schemaVersion=1
        data_v0 = tmp_path / "data_v0"
        data_v0.mkdir(parents=True)
        prefs_file = data_v0 / "prefs.json"
        original_v0 = {
            "mode": "manual",
            "manualRealm": "lothlorien",
            "masterVolume": 0.42,
            "muted": True,
        }
        prefs_file.write_text(json.dumps(original_v0, indent=2), encoding="utf-8")

        engine = mod.AmbienceEngine(
            plugin_root=ROOT,
            data_dir=data_v0,
            update_cache_path=tmp_path / "cache1.json",
            enable_background_updates=False,
        )
        bak_file = data_v0 / "prefs.v0.bak"
        assert bak_file.is_file(), "Expected prefs.v0.bak backup to be created"
        assert json.loads(bak_file.read_text(encoding="utf-8")) == original_v0

        assert engine.prefs["schemaVersion"] == mod.PREFS_SCHEMA_VERSION
        assert engine.prefs["manualRealm"] == "lothlorien"
        assert engine.prefs["masterVolume"] == 0.42
        assert engine.prefs["muted"] is True
        assert engine.prefs["updateCheckIntervalHours"] == 12

        persisted = json.loads(prefs_file.read_text(encoding="utf-8"))
        assert persisted["schemaVersion"] == mod.PREFS_SCHEMA_VERSION
        assert persisted["updateCheckIntervalHours"] == 12

        # 2. Forward-compatible downgrade safety (schemaVersion > current preserves unknown keys)
        data_future = tmp_path / "data_future"
        data_future.mkdir(parents=True)
        future_file = data_future / "prefs.json"
        future_data = {
            "schemaVersion": 99,
            "mode": "manual",
            "manualRealm": "moria",
            "futureFeatureFlag": True,
            "futureNested": {"k": "v"},
        }
        future_file.write_text(json.dumps(future_data), encoding="utf-8")

        migrated_dict, did_migrate = mod.migrate_prefs_dict(future_data, backup_path=future_file)
        assert did_migrate is False
        assert migrated_dict["schemaVersion"] == 99
        assert migrated_dict["futureFeatureFlag"] is True
        assert not (data_future / "prefs.v99.bak").exists()

        engine_future = mod.AmbienceEngine(
            plugin_root=ROOT,
            data_dir=data_future,
            update_cache_path=tmp_path / "cache2.json",
            enable_background_updates=False,
        )
        assert engine_future.prefs["schemaVersion"] == 99
        assert engine_future.prefs["futureFeatureFlag"] is True
        assert engine_future.prefs["futureNested"] == {"k": "v"}

        # Updating a known pref must still preserve unknown future keys and schemaVersion
        engine_future.update_prefs({"muted": True})
        reloaded = json.loads(future_file.read_text(encoding="utf-8"))
        assert reloaded["schemaVersion"] == 99
        assert reloaded["futureFeatureFlag"] is True
        assert reloaded["futureNested"] == {"k": "v"}
        assert reloaded["muted"] is True

        # 3. Corrupt prefs.json on disk must NOT be overwritten on load
        data_corrupt = tmp_path / "data_corrupt"
        data_corrupt.mkdir(parents=True)
        corrupt_file = data_corrupt / "prefs.json"
        corrupt_text = "{not valid json!!!"
        corrupt_file.write_text(corrupt_text, encoding="utf-8")
        engine_corrupt = mod.AmbienceEngine(
            plugin_root=ROOT,
            data_dir=data_corrupt,
            update_cache_path=tmp_path / "cache3.json",
            enable_background_updates=False,
        )
        assert engine_corrupt.prefs["schemaVersion"] == mod.PREFS_SCHEMA_VERSION
        assert corrupt_file.read_text(encoding="utf-8") == corrupt_text, "Corrupt prefs.json must not be clobbered"
        engine_corrupt.stop()
        assert engine_corrupt._stop_event.is_set()

        # 4. bool and negative schemaVersion rejected consistently
        for bad_ver in (True, False, -1, -99, "2", 3.5):
            mig, did_mig = mod.migrate_prefs_dict({"schemaVersion": bad_ver, "mode": "manual"})
            assert did_mig is True and mig["schemaVersion"] == mod.PREFS_SCHEMA_VERSION
            san = mod.sanitize_prefs({"schemaVersion": bad_ver})
            assert san["schemaVersion"] == mod.PREFS_SCHEMA_VERSION

    print("PASS: prefs.json schemaVersion migration, .bak backup, corrupt-file preservation, and downgrade safety verified")


def test_updater_semver_allowlist_zipslip_and_atomic_swap() -> None:
    import io
    import urllib.error

    sys.path.insert(0, str(ROOT / "server"))
    import updater as upd_mod  # type: ignore

    # 1. Semver comparison
    assert upd_mod.parse_semver("1.2.3") == (1, 2, 3)
    assert upd_mod.parse_semver("v2.0.1-beta.1") == (2, 0, 1)
    assert upd_mod.is_newer_version("v1.2.0", "1.1.0") is True
    assert upd_mod.is_newer_version("1.1.1", "1.1.0") is True
    assert upd_mod.is_newer_version("1.1.0", "1.1.0") is False
    assert upd_mod.is_newer_version("1.0.9", "1.1.0") is False
    assert upd_mod.is_newer_version("not-a-ver", "1.1.0") is False

    # 2. Strict HTTPS allowlist
    for ok_url in (
        "https://github.com/devicenul/lotr-ambience-agy/releases/download/v1.2.0/lotr-ambience.zip",
        "https://objects.githubusercontent.com/github-production-release-asset/foo.zip",
        "https://release-assets.githubusercontent.com/github-production-release-asset/bar.zip",
    ):
        assert upd_mod.validate_download_url(ok_url) == ok_url

    for bad_url in (
        "http://github.com/devicenul/lotr-ambience-agy/releases/download/v1.2.0/lotr-ambience.zip",
        "https://evil.example.com/lotr-ambience.zip",
        "https://github.com.evil.com/lotr-ambience.zip",
        "https://user:pass@github.com/lotr-ambience.zip",
        "https://github.com:8443/devicenul/lotr-ambience-agy/releases/download/v1.2.0/lotr-ambience.zip",
        "file:///etc/passwd",
    ):
        try:
            upd_mod.validate_download_url(bad_url)
            raise AssertionError(f"Expected allowlist rejection for {bad_url}")
        except ValueError:
            pass

    # Stripped URL returned
    assert (
        upd_mod.validate_download_url("  https://github.com/devicenul/lotr-ambience-agy/releases/download/v1.2.0/lotr-ambience.zip  ")
        == "https://github.com/devicenul/lotr-ambience-agy/releases/download/v1.2.0/lotr-ambience.zip"
    )

    # 2b. releaseUrl validation
    assert (
        upd_mod.validate_release_url("https://github.com/devicenul/lotr-ambience-agy/releases/tag/v1.2.0")
        == "https://github.com/devicenul/lotr-ambience-agy/releases/tag/v1.2.0"
    )
    for bad_rel in (
        "javascript:alert(1)",
        "http://github.com/devicenul/lotr-ambience-agy",
        "https://evil.com/github.com/foo",
        "https://github.com:8443/devicenul/lotr-ambience-agy",
        "https://github.com",
        "",
        None,
    ):
        assert upd_mod.validate_release_url(bad_rel) is None, f"Expected None for {bad_rel!r}"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)

        # 3. ETag + 304 Not Modified caching
        fake_plugin = tmp_path / "plugins" / "lotr-ambience"
        fake_plugin.mkdir(parents=True)
        (fake_plugin / "plugin.json").write_text(
            json.dumps({"name": "lotr-ambience", "version": "1.1.0"}), encoding="utf-8"
        )
        cache_path = tmp_path / "update_cache.json"
        updater = upd_mod.ReleaseUpdater(plugin_root=fake_plugin, cache_path=cache_path)

        seen_headers: list[dict[str, str]] = []

        class _FakeResp:
            def __init__(self, body: bytes, etag: str) -> None:
                self._bio = io.BytesIO(body)
                self.headers = {"ETag": etag}

            def read(self) -> bytes:
                return self._bio.read()

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        release_payload = json.dumps(
            {
                "tag_name": "v1.2.0",
                "html_url": "https://github.com/devicenul/lotr-ambience-agy/releases/tag/v1.2.0",
                "published_at": "2026-12-26T00:00:00Z",
                "assets": [
                    {
                        "name": "lotr-ambience.zip",
                        "browser_download_url": "https://github.com/devicenul/lotr-ambience-agy/releases/download/v1.2.0/lotr-ambience.zip",
                        "size": 12345,
                    }
                ],
            }
        ).encode("utf-8")

        def mock_opener_200(req, timeout=15):
            seen_headers.append(dict(req.header_items()))
            return _FakeResp(release_payload, 'W/"abc123"')

        st1 = updater.check_for_updates(force=True, opener=mock_opener_200)
        assert st1["updateAvailable"] is True
        assert st1["latestVersion"] == "1.2.0"
        assert st1["lastError"] is None
        assert cache_path.is_file()
        assert json.loads(cache_path.read_text(encoding="utf-8"))["etag"] == 'W/"abc123"'

        def mock_opener_304(req, timeout=15):
            seen_headers.append(dict(req.header_items()))
            raise urllib.error.HTTPError(req.full_url, 304, "Not Modified", {}, None)

        st2 = updater.check_for_updates(force=True, opener=mock_opener_304)
        assert seen_headers[-1].get("If-none-match") == 'W/"abc123"'
        assert st2["updateAvailable"] is True
        assert st2["latestVersion"] == "1.2.0"
        assert st2["lastError"] is None

        # 4. Zip-Slip, absolute path, symlink, and missing manifest rejection
        bad_zips = [
            ("zipslip.zip", [("../escape.txt", b"boom", 0o100644)]),
            ("abs.zip", [("/etc/evil.txt", b"boom", 0o100644)]),
            ("symlink.zip", [("lotr-ambience/link", b"/etc/passwd", 0o120777)]),
            ("nomanifest.zip", [("lotr-ambience/README.md", b"hi", 0o100644)]),
        ]
        for fname, entries in bad_zips:
            zp = tmp_path / fname
            with zipfile.ZipFile(zp, "w") as zf:
                for arcname, data, mode in entries:
                    zi = zipfile.ZipInfo(arcname)
                    zi.external_attr = (mode & 0xFFFF) << 16
                    zf.writestr(zi, data)
            try:
                upd_mod.validate_and_extract_zip(zp, tmp_path / f"extract_{fname}")
                raise AssertionError(f"Expected validation failure for {fname}")
            except ValueError:
                pass

        # 5. Atomic pull + custom audio preservation
        custom_sfx = fake_plugin / "assets" / "audio" / "shire-light" / "sfx" / "my_custom_bird.mp3"
        custom_sfx.parent.mkdir(parents=True, exist_ok=True)
        custom_sfx.write_bytes(b"ID3-user-custom-audio")

        good_zip = tmp_path / "good_1.2.0.zip"
        with zipfile.ZipFile(good_zip, "w") as zf:
            zf.writestr(
                "lotr-ambience/plugin.json",
                json.dumps({"name": "lotr-ambience", "version": "1.2.0"}),
            )
            zf.writestr("lotr-ambience/server/ambience_mcp.py", "# v1.2.0\n")
            zf.writestr(
                "lotr-ambience/assets/audio/shire-light/vignette.mp3",
                b"ID3-release-vignette",
            )

        pull_res = updater.pull_update(target_dir=fake_plugin, local_zip_path=good_zip)
        assert pull_res["ok"] is True
        assert pull_res["previousVersion"] == "1.1.0"
        assert pull_res["installedVersion"] == "1.2.0"
        assert pull_res["reloadRequired"] is True
        assert pull_res["preservedCustomAudioCount"] == 1
        assert json.loads((fake_plugin / "plugin.json").read_text(encoding="utf-8"))["version"] == "1.2.0"
        assert custom_sfx.is_file() and custom_sfx.read_bytes() == b"ID3-user-custom-audio"

        # 6. Atomic swap rollback on failure
        new_dir = tmp_path / "plugins" / "lotr-ambience.new.test"
        new_dir.mkdir(parents=True)
        (new_dir / "plugin.json").write_text(
            json.dumps({"name": "lotr-ambience", "version": "9.9.9"}), encoding="utf-8"
        )
        call_count = {"n": 0}

        def failing_replace(src: Path, dst: Path) -> None:
            call_count["n"] += 1
            if call_count["n"] == 1:
                os.replace(src, dst)
            else:
                raise OSError("Simulated swap failure")

        try:
            upd_mod.atomic_swap_dir(new_dir, fake_plugin, replace_fn=failing_replace)
            raise AssertionError("Expected simulated swap failure")
        except OSError:
            pass

        # Original v1.2.0 must be cleanly rolled back
        assert fake_plugin.is_dir()
        assert json.loads((fake_plugin / "plugin.json").read_text(encoding="utf-8"))["version"] == "1.2.0"
        assert custom_sfx.is_file()

        # 7. Symlinked target_dir (valid and broken) refused without overwriting
        symlink_target = tmp_path / "plugins" / "lotr-ambience-link"
        can_symlink = True
        try:
            symlink_target.symlink_to(fake_plugin, target_is_directory=True)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                can_symlink = False
            else:
                raise

        if can_symlink:
            try:
                updater.pull_update(target_dir=symlink_target, local_zip_path=good_zip)
                raise AssertionError("Expected symlinked target_dir rejection")
            except ValueError:
                pass

            broken_symlink = tmp_path / "plugins" / "lotr-ambience-broken"
            broken_symlink.symlink_to(tmp_path / "nonexistent-target")
            try:
                updater.pull_update(target_dir=broken_symlink, local_zip_path=good_zip)
                raise AssertionError("Expected broken symlink target_dir rejection")
            except ValueError:
                pass

        # 8. updateAvailable gated on assetUrl + assetAvailable exposed + bad releaseUrl scrubbed on cache load
        bad_cache_path = tmp_path / "bad_cache.json"
        bad_cache_path.write_text(
            json.dumps(
                {
                    "latestTag": "v9.9.9",
                    "releaseUrl": "javascript:alert(1)",
                    "assetUrl": None,
                }
            ),
            encoding="utf-8",
        )
        upd_no_asset = upd_mod.ReleaseUpdater(plugin_root=fake_plugin, cache_path=bad_cache_path)
        st_no_asset = upd_no_asset.get_status()
        assert st_no_asset["assetAvailable"] is False
        assert st_no_asset["updateAvailable"] is False
        assert st_no_asset["releaseUrl"] is None

        # 9. preserve_custom_audio_files skips symlinked old_audio & survives file-vs-dir collisions
        old_p = tmp_path / "old_p"
        new_p = tmp_path / "new_p"
        (old_p / "assets" / "audio" / "collide").mkdir(parents=True)
        (old_p / "assets" / "audio" / "collide" / "custom.mp3").write_bytes(b"ID3")
        (old_p / "assets" / "audio" / "ok.mp3").write_bytes(b"ID3-ok")
        (new_p / "assets" / "audio").mkdir(parents=True)
        # Create a FILE at new_p/assets/audio/collide so mkdir() collides
        (new_p / "assets" / "audio" / "collide").write_bytes(b"file-not-dir")
        copied = upd_mod.preserve_custom_audio_files(old_p, new_p)
        assert copied == 1
        assert (new_p / "assets" / "audio" / "ok.mp3").is_file()

        if can_symlink:
            old_sym = tmp_path / "old_sym"
            (old_sym / "assets").mkdir(parents=True)
            (old_sym / "assets" / "audio").symlink_to(old_p / "assets" / "audio", target_is_directory=True)
            assert upd_mod.preserve_custom_audio_files(old_sym, tmp_path / "new_sym") == 0

    print("PASS: Updater semver, HTTPS allowlist, ETag/304, Zip-Slip rejection, symlink/collision safety, custom audio preservation, and atomic swap + rollback verified")


def test_node_launcher_cross_platform() -> None:
    mcp_cfg = json.loads((ROOT / "mcp_config.json").read_text(encoding="utf-8"))
    srv = mcp_cfg["mcpServers"]["ambience"]
    assert srv["command"] == "node"
    assert srv["args"][0] == "${PLUGIN_ROOT}/server/launch_mcp.mjs"

    launcher = ROOT / "server" / "launch_mcp.mjs"
    assert launcher.is_file(), f"Missing {launcher}"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        proc = subprocess.Popen(
            [
                "node",
                str(launcher),
                "--plugin-root",
                str(ROOT),
                "--data-dir",
                str(tmp_path / "data"),
                "--no-background-updates",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
        try:
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {"protocolVersion": "2024-11-05"},
                    }
                )
                + "\n"
            )
            proc.stdin.flush()
            line = proc.stdout.readline()
            assert line, f"Launcher exited prematurely; stderr={proc.stderr.read() if proc.stderr else ''}"
            resp = json.loads(line)
            assert resp["result"]["serverInfo"]["name"] == "lotr-ambience"
            plugin_manifest = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
            assert resp["result"]["serverInfo"]["version"] == plugin_manifest["version"]
        finally:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=5)
    print("PASS: Cross-platform Node MCP launcher verified end-to-end")


if __name__ == "__main__":
    test_mcp_protocol_and_tools()
    test_node_launcher_cross_platform()
    test_all_20_variant_mappings_and_real_rotator()
    test_rotator_linked_mode_honors_slot_variant()
    test_override_scanner_and_clip_security()
    test_prefs_schema_migration_and_downgrade_safety()
    test_updater_semver_allowlist_zipslip_and_atomic_swap()
    test_dist_zip()
    print("ALL E2E TESTS PASSED!")
