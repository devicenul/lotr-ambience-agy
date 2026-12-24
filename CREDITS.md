# Credits & Audio Architecture

## Procedural Web Audio Engine (Default)

All 16 Middle-earth soundscapes (continuous air beds, 96 randomized environmental SFX, stereo algorithmic convolution reverb, and 16 modal musical vignettes) are synthesized locally in real time using the browser's **Web Audio API**. No external audio files, network requests, or copyrighted recordings are bundled.

## Drop-In Override Support (Optional)

The plugin includes a built-in override scanner for `assets/audio/<variantId>/` so users or future releases can drop in:
- **Lyria-generated musical vignettes** (`vignette.opus` / `.mp3` / `.wav`)
- **CC0 field recordings** for air beds (`bed.opus`) or individual ambient SFX (`sfx/<soundId>.opus`)

See [`assets/audio/README.md`](assets/audio/README.md) for exact folder and filename conventions.
