#!/usr/bin/env python3
"""
Generate and master up to 60 sparse, subtle 18-second Middle-earth musical
vignettes (3 slots per each of the 20 realm/day-night variants) using Google's
Lyria 4 (`lyria-4`) via the Gemini Interactions API, plus ffmpeg loudness
normalization (-24 LUFS), smooth fade-in/out, and 96 kbps stereo MP3 encoding
for universal Web Audio API decoding.

Slots per variant:
  1 -> assets/audio/<variant>/vignette.mp3    (primary signature motif)
  2 -> assets/audio/<variant>/vignette-2.mp3  (sparser harmonic/atmospheric chordal variation)
  3 -> assets/audio/<variant>/vignette-3.mp3  (intimate solo-instrument melodic phrase)

Reads the API key from GEMINI_API_KEY env var or ~/.gemini_api_key (never printed).
All prompts specify acoustic instrumentation, musical modes, tempo, and mood only.
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AUDIO_ROOT = ROOT / "assets" / "audio"
RAW_CACHE = Path.home() / ".cache" / "lotr-ambience-lyria-raw"

# 20 variants x 3 slots = 60 distinct acoustic prompts:
#   index 0 (slot 1): primary motif (existing prompts preserved verbatim)
#   index 1 (slot 2): sparser harmonic / atmospheric chordal variation
#   index 2 (slot 3): intimate solo-instrument melodic phrase
VIGNETTES: dict[str, tuple[str, str, str]] = {
    "mordor-dark": (
        (
            "A sparse, brooding 20-second ambient acoustic vignette for low bowed contrabass drone "
            "in E Phrygian mode with a single distant muted low brass swell and faint metallic bowed resonance, "
            "54 BPM, very quiet dynamics, atmospheric and austere, instrumental only, no vocals, no drums."
        ),
        (
            "A minimal, austere 20-second atmospheric chordal vignette for sustained low muted cellos "
            "and contrabass open fifths shifting slowly in E Phrygian mode, 52 BPM, volcanic stillness, "
            "whisper-quiet harmonic swells, instrumental only, no vocals, no drums."
        ),
        (
            "An intimate, stark 20-second solo acoustic vignette for a lone low bass trombone played "
            "with a soft warm mute in E Phrygian mode, 54 BPM, slow sparse descending phrase with long pauses, "
            "very quiet dynamics, instrumental only, no vocals, no drums."
        ),
    ),
    "shire-light": (
        (
            "A quiet, sparse 20-second pastoral folk vignette for solo wooden tin whistle "
            "and softly plucked nylon-string guitar in D Major, 66 BPM. Unhurried, gentle, "
            "intimate acoustic tone, soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A sunlit, airy 20-second sparse harmonic vignette for soft acoustic guitar open voicings "
            "and sustained warm viola drone in D Major, 64 BPM. Gentle meadow afternoon calm, "
            "unhurried chordal breathing room, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, gentle 20-second solo acoustic melodic vignette for unaccompanied wooden "
            "penny whistle in D Major, 66 BPM. Unhurried pastoral phrasing with soft breathy tone "
            "and natural pauses, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "shire-dark": (
        (
            "A warm, hushed 20-second acoustic lullaby vignette for solo wooden fiddle and soft low cello hum "
            "in G Major, 60 BPM. Cozy, twilight pastoral mood, delicate legato phrasing, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A hushed, twilight 20-second sparse chordal vignette for warm low cello fifths and delicate "
            "muted acoustic harp harmonics in G Major, 58 BPM. Starlit country evening stillness, "
            "soft lingering chords, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, tender 20-second solo acoustic melodic vignette for unaccompanied warm nylon-string "
            "guitar played fingerstyle in G Major, 60 BPM. Quiet evening lullaby phrasing, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "hobbit-hole-light": (
        (
            "An intimate, cozy 20-second chamber vignette for fingerpicked acoustic lute and soft Celtic harp "
            "arpeggios in C Major, 68 BPM. Warm domestic sunlit study feel, sparse notes with breathing room, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A warm, quiet 20-second sparse harmonic vignette for softly rolled acoustic lute chords "
            "and gentle sustained wooden recorder hum in C Major, 66 BPM. Sunlit parlor stillness, "
            "airy resonant intervals, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, unhurried 20-second solo acoustic melodic vignette for unaccompanied wooden "
            "baroque lute in C Major, 68 BPM. Cozy domestic phrasing with delicate plucked resonance, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "hobbit-hole-dark": (
        (
            "A reflective, fireside-warm 20-second acoustic vignette for soft solo wooden clarinet "
            "and gentle plucked harp chords in A Dorian, 58 BPM. Late-evening candlelit calm, "
            "sparse phrasing, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A cozy, candlelit 20-second sparse chordal vignette for warm muted cello and soft low harp "
            "intervals in A Dorian, 56 BPM. Fireside evening quiet, slow gentle harmonic drift, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, wistful 20-second solo acoustic melodic vignette for unaccompanied warm "
            "solo cello played gently near the fingerboard in A Dorian, 58 BPM. Fireside reflection, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "rivendell-light": (
        (
            "A delicate, luminous 20-second chamber vignette for Celtic lever harp arpeggios joined by a "
            "breathy wooden alto flute in E Dorian, 64 BPM. Autumn valley serenity, airy acoustic reverb, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An airy, luminous 20-second sparse harmonic vignette for sustained chamber strings harmonics "
            "and occasional resonant Celtic harp fifths in E Dorian, 62 BPM. Golden valley terrace calm, "
            "soft natural reverb, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, graceful 20-second solo acoustic melodic vignette for unaccompanied breathy "
            "wooden alto flute in E Dorian, 64 BPM. Flowing autumn phrase with lingering stillness, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "rivendell-dark": (
        (
            "A serene, timeless 20-second nocturnal vignette for sparse solo concert harp over a "
            "sustained airy strings harmonic pad in B minor, 56 BPM. Moonlit stillness, delicate resonance, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A moonlit, hushed 20-second atmospheric chordal vignette for distant muted strings "
            "and soft glass-clear harp harmonics in B minor, 54 BPM. Silver mist serenity, "
            "slow floating harmonies, whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, contemplative 20-second solo acoustic melodic vignette for unaccompanied "
            "concert harp in B minor, 56 BPM. Delicate sparse nocturne phrasing with generous silence, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "minas-tirith-light": (
        (
            "A stately, restrained 20-second chamber vignette for a single distant muted French horn phrase "
            "over a soft sustained cello and viola fifth in D Dorian, 62 BPM. Noble high-altitude spaciousness, "
            "gentle dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A spacious, noble 20-second sparse harmonic vignette for sustained warm low strings "
            "and distant soft brass fifths in D Dorian, 60 BPM. Sunlit stone citadel stillness, "
            "wide open chords, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, dignified 20-second solo acoustic melodic vignette for unaccompanied solo viola "
            "played with warm open resonance in D Dorian, 62 BPM. Stately unhurried phrase, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "minas-tirith-dark": (
        (
            "A watchful, solemn 20-second nocturnal vignette for low solo cello and a very faint distant "
            "muted brass swell in C minor, 54 BPM. Cool mountain night atmosphere, sparse and dignified, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A solemn, hushed 20-second atmospheric chordal vignette for low muted strings holding "
            "slow open intervals in C minor, 52 BPM. Nighttime stone battlement vigil, "
            "deep calm resonance, whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, restrained 20-second solo acoustic melodic vignette for unaccompanied distant "
            "muted French horn in C minor, 54 BPM. Slow noble nocturnal phrase with long pauses, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "lothlorien-light": (
        (
            "An ethereal, weightless 20-second acoustic vignette for high shimmering harp harmonics and "
            "a soft breathy wooden flute in F-sharp Lydian, 60 BPM. Sunlit golden canopy tranquility, "
            "delicate floating phrasing, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A floating, sunlit 20-second sparse harmonic vignette for high bowed violin harmonics "
            "and soft celesta-like harp overtones in F-sharp Lydian, 58 BPM. Weightless golden wood calm, "
            "shimmering stillness, whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, delicate 20-second solo acoustic melodic vignette for unaccompanied silver "
            "concert flute played softly in F-sharp Lydian, 60 BPM. Airy weightless phrasing, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "lothlorien-dark": (
        (
            "A dreamlike, hushed 20-second nocturnal vignette for slow glass-like bowed strings pad with "
            "a single sparse harp motif in D Lydian minor, 52 BPM. Starlit forest stillness, "
            "whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An ethereal, starlit 20-second atmospheric chordal vignette for soft bowed string harmonics "
            "drifting over quiet deep viola resonance in D Lydian, 50 BPM. Silver-lit canopy calm, "
            "slow crystalline chords, whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, hushed 20-second solo acoustic melodic vignette for unaccompanied Celtic harp "
            "harmonics in D Lydian, 52 BPM. Sparse starlight notes with long reverberant decay, "
            "whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "moria-dark": (
        (
            "An ancient, stark 20-second subterranean vignette for sparse resonant low bowed cello and a "
            "deep cavernous sub-drone in A Phrygian, 50 BPM. Vast stone hall decay, austere and quiet, "
            "instrumental only, no vocals, no percussion."
        ),
        (
            "A vast, echoing 20-second atmospheric chordal vignette for deep contrabass and low cello "
            "open fifths reverberating slowly in A Phrygian, 48 BPM. Ancient subterranean stone hall calm, "
            "whisper-quiet swells, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, solemn 20-second solo acoustic melodic vignette for unaccompanied low bowed "
            "cello in A Phrygian, 50 BPM. Slow austere phrase echoing softly in deep stone, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "grey-havens-light": (
        (
            "A wistful, open 20-second coastal vignette for solo low wooden whistle and a warm soft "
            "acoustic strings swell in G Major resolving to E minor, 62 BPM. Sunset harbour calm, "
            "bittersweet and gentle, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An open, bittersweet 20-second sparse harmonic vignette for warm sustained chamber strings "
            "and gentle acoustic harp swells moving between G Major and E minor, 60 BPM. Sunlit sea horizon calm, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, wistful 20-second solo acoustic melodic vignette for unaccompanied low wooden "
            "Irish whistle in G Major resolving to E minor, 62 BPM. Gentle coastal phrasing with soft breath, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "grey-havens-dark": (
        (
            "A calm, departing 20-second moonlit vignette for soft solo harp and a distant legato cello line "
            "in E minor, 56 BPM. Silver sea-mist stillness, unhurried and peaceful, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A peaceful, nocturnal 20-second atmospheric chordal vignette for muted strings pad and "
            "slow resonant low harp intervals in E minor, 54 BPM. Moonlit harbour mist stillness, "
            "gentle breathing chords, whisper-quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, serene 20-second solo acoustic melodic vignette for unaccompanied warm solo "
            "cello playing a slow departing phrase in E minor, 56 BPM. Peaceful silver tide calm, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "isengard-light": (
        (
            "A contemplative, tranquil 20-second chamber vignette for solo classical nylon guitar and a "
            "soft gentle oboe reed phrase in A Dorian, 66 BPM. Scholarly sunlit garden stillness, "
            "sparse acoustic tone, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A tranquil, scholarly 20-second sparse harmonic vignette for soft classical guitar chords "
            "and gentle sustained wooden chamber strings in A Dorian, 64 BPM. Sunlit walled orchard calm, "
            "unhurried resonant intervals, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, reflective 20-second solo acoustic melodic vignette for unaccompanied warm "
            "wooden oboe played softly in A Dorian, 66 BPM. Contemplative sunlit garden phrase, "
            "very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "isengard-dark": (
        (
            "A tense, dark 20-second atmospheric vignette for low muted bowed double-bass ostinato "
            "and distant dark low brass fifths in D Locrian, 58 BPM. Brooding industrial shadow, "
            "restrained low volume, instrumental only, no vocals, no drums."
        ),
        (
            "A brooding, restrained 20-second sparse harmonic vignette for low bowed contrabass and "
            "muted bassoon drones shifting darkly in D Locrian, 56 BPM. Deep subterranean foundry shadow, "
            "very quiet atmospheric tension, instrumental only, no vocals, no drums."
        ),
        (
            "An intimate, dark 20-second solo acoustic melodic vignette for unaccompanied low bassoon "
            "in D Locrian, 58 BPM. Sparse austere descending motif with slow pauses, "
            "very quiet dynamics, instrumental only, no vocals, no drums."
        ),
    ),
    "edoras-light": (
        (
            "A warm, sweeping 20-second acoustic plains vignette for solo Hardanger fiddle and a low "
            "open-fifth cello drone in D Dorian, 64 BPM. Sunlit windswept grassland warmth, "
            "unhurried lyrical phrasing, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An open, sunlit 20-second sparse harmonic vignette for sustained warm viola and cello "
            "open fifths with resonant sympathetic Nordic fiddle overtones in G Mixolydian, 60 BPM. "
            "Golden hilltop plains calm, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, noble 20-second solo acoustic melodic vignette for unaccompanied Nordic violin "
            "played with warm open-string resonance in D Dorian, 64 BPM. Gentle sunlit plains phrasing "
            "with natural pauses, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "edoras-dark": (
        (
            "A hushed, reflective 20-second nocturnal vignette for solo Nordic fiddle over a warm low "
            "cello and viola drone in D minor, 56 BPM. Starlit timber hall calm, delicate legato phrasing, "
            "very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A quiet, ember-warm 20-second atmospheric chordal vignette for sustained muted low cello "
            "and viola open fifths shifting gently in A Dorian, 54 BPM. Starlit windswept hilltop night, "
            "whisper-quiet swells, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, wistful 20-second solo acoustic melodic vignette for unaccompanied Hardanger "
            "fiddle played softly near the fingerboard in D minor, 56 BPM. Nocturnal hall stillness "
            "with lingering pauses, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "argonath-light": (
        (
            "A solemn, monumental 20-second canyon vignette for a single distant low French horn phrase "
            "over expansive resonant low strings in C Dorian, 58 BPM. Sunlit stone river gorge awe, "
            "spacious natural reverb, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An expansive, majestic 20-second sparse harmonic vignette for sustained low cellos, violas, "
            "and faint distant muted brass open fifths in G minor, 56 BPM. Towering sunlit canyon cliff "
            "stillness, wide resonant chords, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, dignified 20-second solo acoustic melodic vignette for unaccompanied distant "
            "muted French horn echoing softly across vast canyon walls in C Dorian, 58 BPM. Slow noble "
            "phrase with generous silence, very soft dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
    "argonath-dark": (
        (
            "A deep, nocturnal 20-second river-gorge vignette for bowed cello and contrabass with faint "
            "distant muted brass fifths over cavern reverb in C minor, 52 BPM. Moonlit river stillness, "
            "solemn and spacious, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
        (
            "A hushed, cavernous 20-second atmospheric chordal vignette for deep contrabass and muted "
            "low strings holding slow open intervals in F Dorian, 50 BPM. Moonlit stone gorge serenity, "
            "whisper-quiet swells, instrumental only, no vocals, no percussion."
        ),
        (
            "An intimate, contemplative 20-second solo acoustic melodic vignette for unaccompanied deep "
            "bowed cello echoing softly in a nocturnal stone gorge in C minor, 52 BPM. Slow unhurried "
            "phrase with long pauses, very quiet dynamics, instrumental only, no vocals, no percussion."
        ),
    ),
}


def load_api_key() -> str:
    env_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if env_key:
        return env_key
    key_file = Path.home() / ".gemini_api_key"
    if key_file.is_file():
        return key_file.read_text(encoding="utf-8").strip()
    raise RuntimeError("GEMINI_API_KEY not set and ~/.gemini_api_key not found")


def slot_filename(slot: int) -> str:
    return "vignette.mp3" if slot == 1 else f"vignette-{slot}.mp3"


def raw_cache_filename(variant_id: str, slot: int) -> str:
    return f"{variant_id}.mp3" if slot == 1 else f"{variant_id}-{slot}.mp3"


def call_lyria4(api_key: str, tag: str, prompt: str) -> bytes:
    body = json.dumps({"model": "lyria-4", "input": prompt}).encode("utf-8")
    for attempt in range(1, 4):
        req = urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/interactions",
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Api-Revision": "2026-05-20",
                "x-goog-api-key": api_key,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=240) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            audio_b64 = None
            for step in data.get("steps", []):
                for item in step.get("content", []):
                    if item.get("type") == "audio" and item.get("data"):
                        audio_b64 = item["data"]
            if not audio_b64:
                for item in data.get("outputs", []):
                    if item.get("type") == "audio" and item.get("data"):
                        audio_b64 = item["data"]
            if not audio_b64:
                raise RuntimeError(f"No audio block returned for {tag} (status={data.get('status')})")
            return base64.b64decode(audio_b64)
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < 3:
                wait = attempt * 6
                print(f"  [{tag}] HTTP {exc.code}, retrying in {wait}s...", flush=True)
                time.sleep(wait)
                continue
            raise RuntimeError(f"[{tag}] HTTP {exc.code}: {exc.reason}") from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            if attempt < 3:
                wait = attempt * 6
                print(f"  [{tag}] Network error ({exc}), retrying in {wait}s...", flush=True)
                time.sleep(wait)
                continue
            raise RuntimeError(f"[{tag}] Network error: {exc}") from None
    raise RuntimeError(f"[{tag}] Exhausted retries")


def probe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        text=True,
    ).strip()
    return float(out)


def master_clip(raw_path: Path, dest_path: Path) -> tuple[int, float]:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    dur = probe_duration(raw_path)
    target_dur = min(18.0, max(12.0, dur - 1.0))
    start_sec = 2.0 if dur >= target_dur + 3.0 else 0.0
    fade_out_start = max(0.5, target_dur - 3.5)

    af = (
        f"lowpass=f=7500,"
        f"loudnorm=I=-24:TP=-2:LRA=7,"
        f"afade=t=in:st=0:d=2.5,"
        f"afade=t=out:st={fade_out_start:.2f}:d=3.5"
    )
    tmp_path = dest_path.with_suffix(".tmp.mp3")
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-ss",
                f"{start_sec:.2f}",
                "-t",
                f"{target_dur:.2f}",
                "-i",
                str(raw_path),
                "-af",
                af,
                "-c:a",
                "libmp3lame",
                "-b:a",
                "96k",
                "-ar",
                "44100",
                "-ac",
                "2",
                str(tmp_path),
            ],
            check=True,
        )
        size = tmp_path.stat().st_size
        if not (30_000 <= size <= 650_000):
            raise RuntimeError(f"{dest_path.name} size out of bounds: {size}")
        out_dur = probe_duration(tmp_path)
        os.replace(tmp_path, dest_path)
        return size, out_dur
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise


def _is_valid_mastered(path: Path) -> bool:
    return path.is_file() and (30_000 <= path.stat().st_size <= 650_000)


def _is_valid_raw(path: Path) -> bool:
    return path.is_file() and path.stat().st_size >= 10_000


def process_one(
    api_key: str,
    variant_id: str,
    slot: int,
    prompt: str,
    *,
    skip_existing: bool = True,
    force: bool = False,
) -> tuple[str, int, float, bool]:
    RAW_CACHE.mkdir(parents=True, exist_ok=True)
    tag = f"{variant_id}/slot-{slot}"
    raw_path = RAW_CACHE / raw_cache_filename(variant_id, slot)
    dest_path = AUDIO_ROOT / variant_id / slot_filename(slot)

    if skip_existing and not force and _is_valid_mastered(dest_path):
        size = dest_path.stat().st_size
        print(f"[SKIP] {tag} -> {dest_path.relative_to(ROOT)} ({size/1024:.1f} KiB)", flush=True)
        return tag, size, 0.0, True

    if force or not _is_valid_raw(raw_path):
        print(f"[GEN] {tag} via lyria-4...", flush=True)
        raw_bytes = call_lyria4(api_key, tag, prompt)
        raw_path.write_bytes(raw_bytes)
    else:
        print(f"[CACHE] {tag} reusing {raw_path.name}", flush=True)

    size, dur = master_clip(raw_path, dest_path)
    print(f"[OK] {tag} -> {dest_path.relative_to(ROOT)} ({size/1024:.1f} KiB, {dur:.1f}s)", flush=True)
    return tag, size, dur, False


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate and master Lyria 4 Middle-earth musical vignettes (up to 3 per variant, 60 total)."
    )
    parser.add_argument(
        "--count",
        type=int,
        choices=(1, 2, 3),
        default=3,
        help="Number of vignette slots to generate per variant (1..3, default: 3).",
    )
    parser.add_argument(
        "--skip-existing",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Skip slots whose mastered MP3 already exists (default: true). Use --no-skip-existing to remaster.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        default=False,
        help="Force regeneration from Lyria 4 and remastering even if files already exist.",
    )
    parser.add_argument(
        "--variant",
        choices=sorted(VIGNETTES.keys()),
        default=None,
        help="Target a single variant ID (e.g., rivendell-light) instead of all 20 variants.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    # Seed shire-light slot 1 from prior test if present
    seed = Path("/tmp/test-shire-light-raw.mp3")
    RAW_CACHE.mkdir(parents=True, exist_ok=True)
    if seed.is_file() and not (RAW_CACHE / "shire-light.mp3").is_file():
        (RAW_CACHE / "shire-light.mp3").write_bytes(seed.read_bytes())

    variant_ids = [args.variant] if args.variant else list(VIGNETTES.keys())
    jobs: list[tuple[str, int, str]] = []
    for vid in variant_ids:
        prompts = VIGNETTES[vid]
        for slot in range(1, args.count + 1):
            jobs.append((vid, slot, prompts[slot - 1]))

    needs_api = any(
        args.force
        or (
            not (args.skip_existing and _is_valid_mastered(AUDIO_ROOT / vid / slot_filename(slot)))
            and not _is_valid_raw(RAW_CACHE / raw_cache_filename(vid, slot))
        )
        for vid, slot, _ in jobs
    )
    api_key = load_api_key() if needs_api else ""

    results = []
    failures: list[tuple[str, str]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        fut_map = {
            pool.submit(
                process_one,
                api_key,
                vid,
                slot,
                prompt,
                skip_existing=args.skip_existing,
                force=args.force,
            ): f"{vid}/slot-{slot}"
            for vid, slot, prompt in jobs
        }
        for fut in concurrent.futures.as_completed(fut_map):
            tag = fut_map[fut]
            try:
                results.append(fut.result())
            except Exception as exc:
                failures.append((tag, str(exc)))
                print(f"[FAIL] {tag}: {exc}", file=sys.stderr, flush=True)

    results.sort()
    total_bytes = sum(r[1] for r in results)
    skipped = sum(1 for r in results if r[3])
    generated = len(results) - skipped
    print(
        f"\nProcessed {len(results)}/{len(jobs)} Lyria 4 vignettes "
        f"({generated} generated/mastered, {skipped} skipped, {total_bytes / (1024*1024):.2f} MiB total)."
    )
    if failures:
        print(f"Failed ({len(failures)}):", file=sys.stderr)
        for tag, err in sorted(failures):
            print(f"  - {tag}: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
