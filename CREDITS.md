# Credits & Audio Architecture

## Musical Vignettes (Lyria 4)

All 16 sparse 18-second modal musical vignettes (`assets/audio/<variantId>/vignette.mp3`) were pre-generated offline using Google's **Lyria 4** (`lyria-4`) via the Gemini Interactions API, prompted strictly by acoustic instrumentation, musical modes, tempo, and mood (zero copyrighted film scores or motifs). Each track is loudness-normalized to **-24 LUFS** with smooth fade-in/fade-out tails and encoded at 96 kbps stereo MP3 for universal Web Audio API playback. Lyria outputs carry embedded SynthID/C2PA provenance metadata.

## Procedural Environmental Soundscapes (Web Audio API)

Continuous air/room beds, 96 randomized environmental SFX (6 per variant), and stereo algorithmic convolution reverb are synthesized locally in real time using the browser's **Web Audio API** with zero external network requests.

## Drop-In Override Support

The built-in override scanner checks `assets/audio/<variantId>/` so you can also drop in custom or CC0 field recordings for air beds (`bed.mp3` / `.opus` / `.wav`) or individual ambient SFX (`sfx/<soundId>.mp3`), or swap any vignette. See [`assets/audio/README.md`](assets/audio/README.md) for conventions.
