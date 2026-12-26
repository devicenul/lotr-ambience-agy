#!/usr/bin/env python3
"""End-to-end automated tests for lotr-ambience MCP server, sync, overrides, and zip package."""

from __future__ import annotations

import base64
import json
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
                "app_get_state",
                "app_update_prefs",
                "app_get_audio_clip",
            ):
                assert expected in tools, f"Missing tool {expected}"

            open_meta = tools["open_ambience"]["_meta"]
            assert open_meta["ui"]["resourceUri"] == "ui://lotr-ambience/app.html"
            eps = open_meta["com.google.antigravity/ui"]["entrypoints"]
            assert any(e["type"] == "aux_pane" and e.get("hideFloatingComposer") is True for e in eps)
            assert any(e["type"] == "global" for e in eps)

            for app_only in ("app_get_state", "app_update_prefs", "app_get_audio_clip"):
                assert tools[app_only]["_meta"]["ui"]["visibility"] == ["app"]

            set_props = tools["set_ambience"]["inputSchema"]["properties"]
            for field in (
                "bedVolume",
                "sfxVolume",
                "vignetteVolume",
                "vignetteIntervalMin",
                "vignetteIntervalMax",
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
            assert sc["resolved"]["syncedWithRotator"] is True
            assert sc["resolved"]["variantId"] == "isengard-dark"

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
                    "arguments": {"bedVolume": 0.5, "sfxVolume": 0.8, "muted": True},
                },
            )["result"]["structuredContent"]
            assert upd["prefs"]["bedVolume"] == 0.5
            assert upd["prefs"]["sfxVolume"] == 0.8
            assert upd["prefs"]["muted"] is True

            # Verify prefs.json written atomically on disk
            saved = json.loads((data_dir / "prefs.json").read_text(encoding="utf-8"))
            assert saved["manualRealm"] == "rivendell"
            assert saved["muted"] is True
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
            "lotr-ambience/server/ambience_mcp.py",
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


if __name__ == "__main__":
    test_mcp_protocol_and_tools()
    test_all_20_variant_mappings_and_real_rotator()
    test_rotator_linked_mode_honors_slot_variant()
    test_override_scanner_and_clip_security()
    test_dist_zip()
    print("ALL E2E TESTS PASSED!")
