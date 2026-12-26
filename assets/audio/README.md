# Drop-In Audio Overrides (`assets/audio/`)

`lotr-ambience` ships with a 100% self-contained procedural Web Audio engine across all 20 Middle-earth variants, requiring zero external audio files or network access.

If you want to replace any procedural air bed, ambient SFX, or musical vignette with custom recordings (for example, **Lyria-generated musical vignettes** or **CC0 field recordings**), drop audio files into this directory using the layout below. **No code changes or rebuilds are required** — the MCP server automatically scans `assets/audio/` and streams matching clips to the sidecar UI.

## Directory Layout

```text
assets/audio/
└── <variantId>/
    ├── bed.opus              # Optional continuous air/room bed override (looped)
    ├── vignette.opus         # Optional 15–20s musical vignette override
    └── sfx/
        ├── <soundId>.opus    # Optional individual ambient SFX override
        └── ...
```

Supported formats (checked in priority order): `.opus`, `.mp3`, `.wav`.
Keep each clip under **700 KiB** so base64 transfer over MCP stays well under the 1 MiB message limit (Opus at 48–64 kbps easily fits 60–90 seconds in < 600 KiB).

## Valid `<variantId>` Folders (20 Variants)

| Realm | Light Variant | Dark Variant |
| --- | --- | --- |
| Mordor Plains | *(Dark only)* | `mordor-dark` |
| The Shire | `shire-light` | `shire-dark` |
| Hobbit Hole | `hobbit-hole-light` | `hobbit-hole-dark` |
| Rivendell | `rivendell-light` | `rivendell-dark` |
| Minas Tirith | `minas-tirith-light` | `minas-tirith-dark` |
| Lothlórien | `lothlorien-light` | `lothlorien-dark` |
| Mines of Moria | *(Dark only)* | `moria-dark` |
| The Grey Havens | `grey-havens-light` | `grey-havens-dark` |
| Isengard | `isengard-light` | `isengard-dark` |
| Edoras | `edoras-light` | `edoras-dark` |
| The Argonath | `argonath-light` | `argonath-dark` |

## Example

To override the Rivendell (Light) musical vignette and waterfall SFX:

```text
assets/audio/rivendell-light/vignette.opus
assets/audio/rivendell-light/sfx/waterfalls.opus
```

All other sounds in `rivendell-light` will continue using the built-in procedural Web Audio synthesizers seamlessly.
