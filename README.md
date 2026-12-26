<p align="center">
  <img src="assets/logo.svg" width="88" height="88" alt="Middle-earth Ambience" />
</p>

<h1 align="center">Middle-earth Ambience</h1>

<p align="center">
  <em>Quiet, living Middle-earth soundscapes for <a href="https://antigravity.google">Antigravity</a> — built to sit gently behind your work, never in front of it.</em>
</p>

---

Sometimes you want your editor to feel a little more like a cozy hobbit hole in the rain, a sunlit valley in Rivendell, or the distant rumble of Mordor — without opening a browser tab, fighting YouTube ads, or drowning out your own thoughts.

**Middle-earth Ambience** (`lotr-ambience`) is a self-contained Web Audio companion plugin for Antigravity. Everything is synthesized live in the panel with zero external runtime dependencies, and it pairs right out of the box with **LotR Theme Rotator** so your soundscape drifts naturally alongside your theme.

## Designed to Stay Out of Your Way

Most ambient apps start way too loud and get fatiguing after ten minutes. This one is tuned around a **subtle background loudness philosophy**:

- **Faint by default**: Master volume starts at **25%** with a gentle lowpass ceiling and a soft safety compressor, so you can leave your system volume right where it is.
- **Uncluttered layering**: Each soundscape pairs a soft, continuous air/room bed with **6 randomized environmental SFX** that drift in across the stereo field with natural pitch and filter variation — usually 2–3 overlapping gently, never a wall of noise.
- **Rare musical vignettes**: Every few minutes, a brief **15–20 second** procedural acoustic-style motif in a realm-appropriate mode (Phrygian, Dorian, Lydian, Major/minor) fades in softly, gently ducks the SFX while it breathes, and slips back into the mist.
- **4-second crossfades**: Switching realms or shifting between Light and Dark mode never cuts abruptly.

## Seamless Pairing with LotR Theme Rotator

If you use **`lotr-theme-rotator`**, Middle-earth Ambience watches its `state.json` every 5 seconds in **Auto** mode. Whenever your theme rotates — or you toggle Antigravity between Light and Dark mode — the soundscape crossfades to match automatically.

Prefer to linger in Lothlórien while coding in a Mordor theme? Click any realm in the panel (or ask your agent) to switch to **Manual** mode anytime, and toggle back to **Auto** whenever you're ready.

## 11 Realms, 20 Soundscapes

Every realm has its own tailored daytime and nighttime atmosphere (with Mordor and Moria staying eternally dark):

| Realm | Light Variant | Dark Variant |
| --- | --- | --- |
| **The Shire** | Sunlit meadow breeze, birdsong, distant stream | Warm dusk crickets, owls, rustling hedgerows |
| **Hobbit Hole** | Kettle hum, soft garden rain, ticking hearth | Crackling fireplace, creaking timber, night rain |
| **Rivendell** | Cascading waterfalls, valley wind, clear chimes | Moonlit falls, night breeze, distant elven strings |
| **Lothlórien** | Golden mallorn leaves, sunlit canopy shimmer | Starlit forest hush, silver wind, gentle resonance |
| **Minas Tirith** | High marble wind, banners, distant courtyard bells | Quiet watchtower gusts, stone echoes, night horns |
| **The Grey Havens** | Coastal gulls, rolling tide, rigging in the breeze | Calm harbor swells, foghorn hush, creaking hulls |
| **Isengard** | Stone courtyard wind, distant cogs and crows | Deep caverns, forge bellows, rumbling machinery |
| **Mines of Moria** | *(Dark only)* | Vast cavernous air, water drips, distant stone echoes |
| **Mordor** | *(Dark only)* | Volcanic rumble, ash wind, distant ember crackles |
| **Edoras** | Sweeping plains wind, banners, distant hoofbeats & war-horn | Alpine night wind, gate brazier, distant owl & Hardanger drone |
| **The Argonath** | Rushing river gorge, cliff water-slap, canoe paddle & eagle | Deep nocturnal Anduin current, echoing cliff slap & solemn horn |

## Drop-In Custom Audio & Lyria Overrides

Love the procedural synth, or want to blend in your own **Lyria** musical vignettes or CC0 field recordings? You can override any realm's bed, individual SFX, or musical vignette with zero code changes.

Just drop `.opus`, `.mp3`, or `.wav` files into [`assets/audio/`](assets/audio/README.md) using the folder layout documented there — the server picks them up automatically and falls back cleanly to the built-in synth for anything not overridden.

## Installation

1. Grab `lotr-ambience.zip` from the latest [GitHub Release](https://github.com/devicenul/lotr-ambience-agy/releases/latest) (or package it locally with `python3 -B tools/package.py`).
2. Extract it into `~/.gemini/config/plugins/lotr-ambience/`.
3. Open **Ambience** from the Antigravity side pane (`+` menu), the left sidebar, or simply ask: *"Open Middle-earth Ambience"*.

## MCP Tools

You can also control the ambience directly through conversation:

| Tool | What it does |
| --- | --- |
| `open_ambience` | Opens the interactive Middle-earth Ambience panel (`aux_pane` & `global`). |
| `set_ambience` | Changes `realm`, `mode` (`auto`/`manual`), `dayNightOverride`, `muted`, `masterVolume`, or `vignettesEnabled`. |
| `get_ambience_status` | Reports the active resolved soundscape, Theme Rotator sync status, and mixer levels. |

## Development

```bash
# Build the self-contained MCP App UI
cd ui-src && npm install && npm run build

# Package dist/lotr-ambience.zip
python3 -B tools/package.py

# Run automated stdio MCP, sync, override & packaging E2E tests
python3 -B tests/test_mcp_e2e.py
```

See [CREDITS.md](CREDITS.md) for attribution notes.
