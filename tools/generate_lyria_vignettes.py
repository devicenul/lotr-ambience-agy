#!/usr/bin/env python3
"""
Generate and master 16 sparse, subtle 18-second Middle-earth musical vignettes
using Google's Lyria 4 (`lyria-4`) via the Gemini Interactions API, plus ffmpeg
loudness normalization (-24 LUFS), smooth fade-in/out, and 96 kbps stereo MP3
encoding for universal Web Audio API decoding.

Reads the API key from GEMINI_API_KEY env var or ~/.gemini_api_key (never printed).
All prompts specify acoustic instrumentation, musical modes, tempo, and mood only.
"""
from __future__ import annotations

import base64
import concurrent.futures
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AUDIO_ROOT = ROOT / "assets" / "audio"
RAW_CACHE = Path.home() / ".cache" / "lotr-ambience-lyria-raw"

VIGNETTES: dict[str, str] = {
    "mordor-dark": (
        "A sparse, brooding 20-second ambient acoustic vignette for low bowed contrabass drone "
        "in E Phrygian mode with a single distant muted low brass swell and faint metallic bowed resonance, "
        "54 BPM, very quiet dynamics, atmospheric and austere, instrumental only, no vocals, no drums."
    ),
    "shire-light": (
        "A quiet, sparse 20-second pastoral folk vignette for solo wooden tin whistle "
        "and softly plucked nylon-string guitar in D Major, 66 BPM. Unhurried, gentle, "
        "intimate acoustic tone, soft dynamics, instrumental only, no vocals, no percussion."
    ),
    "shire-dark": (
        "A warm, hushed 20-second acoustic lullaby vignette for solo wooden fiddle and soft low cello hum "
        "in G Major, 60 BPM. Cozy, twilight pastoral mood, delicate legato phrasing, "
        "very soft dynamics, instrumental only, no vocals, no percussion."
    ),
    "hobbit-hole-light": (
        "An intimate, cozy 20-second chamber vignette for fingerpicked acoustic lute and soft Celtic harp "
        "arpeggios in C Major, 68 BPM. Warm domestic sunlit study feel, sparse notes with breathing room, "
        "very quiet dynamics, instrumental only, no vocals, no percussion."
    ),
    "hobbit-hole-dark": (
        "A reflective, fireside-warm 20-second acoustic vignette for soft solo wooden clarinet "
        "and gentle plucked harp chords in A Dorian, 58 BPM. Late-evening candlelit calm, "
        "sparse phrasing, very quiet dynamics, instrumental only, no vocals, no percussion."
    ),
    "rivendell-light": (
        "A delicate, luminous 20-second chamber vignette for Celtic lever harp arpeggios joined by a "
        "breathy wooden alto flute in E Dorian, 64 BPM. Autumn valley serenity, airy acoustic reverb, "
        "very soft dynamics, instrumental only, no vocals, no percussion."
    ),
    "rivendell-dark": (
        "A serene, timeless 20-second nocturnal vignette for sparse solo concert harp over a "
        "sustained airy strings harmonic pad in B minor, 56 BPM. Moonlit stillness, delicate resonance, "
        "very quiet dynamics, instrumental only, no vocals, no percussion."
    ),
    "minas-tirith-light": (
        "A stately, restrained 20-second chamber vignette for a single distant muted French horn phrase "
        "over a soft sustained cello and viola fifth in D Dorian, 62 BPM. Noble high-altitude spaciousness, "
        "gentle dynamics, instrumental only, no vocals, no percussion."
    ),
    "minas-tirith-dark": (
        "A watchful, solemn 20-second nocturnal vignette for low solo cello and a very faint distant "
        "muted brass swell in C minor, 54 BPM. Cool mountain night atmosphere, sparse and dignified, "
        "very soft dynamics, instrumental only, no vocals, no percussion."
    ),
    "lothlorien-light": (
        "An ethereal, weightless 20-second acoustic vignette for high shimmering harp harmonics and "
        "a soft breathy wooden flute in F-sharp Lydian, 60 BPM. Sunlit golden canopy tranquility, "
        "delicate floating phrasing, very quiet dynamics, instrumental only, no vocals, no percussion."
    ),
    "lothlorien-dark": (
        "A dreamlike, hushed 20-second nocturnal vignette for slow glass-like bowed strings pad with "
        "a single sparse harp motif in D Lydian minor, 52 BPM. Starlit forest stillness, "
        "whisper-quiet dynamics, instrumental only, no vocals, no percussion."
    ),
    "moria-dark": (
        "An ancient, stark 20-second subterranean vignette for sparse resonant low bowed cello and a "
        "deep cavernous sub-drone in A Phrygian, 50 BPM. Vast stone hall decay, austere and quiet, "
        "instrumental only, no vocals, no percussion."
    ),
    "grey-havens-light": (
        "A wistful, open 20-second coastal vignette for solo low wooden whistle and a warm soft "
        "acoustic strings swell in G Major resolving to E minor, 62 BPM. Sunset harbour calm, "
        "bittersweet and gentle, very soft dynamics, instrumental only, no vocals, no percussion."
    ),
    "grey-havens-dark": (
        "A calm, departing 20-second moonlit vignette for soft solo harp and a distant legato cello line "
        "in E minor, 56 BPM. Silver sea-mist stillness, unhurried and peaceful, "
        "very quiet dynamics, instrumental only, no vocals, no percussion."
    ),
    "isengard-light": (
        "A contemplative, tranquil 20-second chamber vignette for solo classical nylon guitar and a "
        "soft gentle oboe reed phrase in A Dorian, 66 BPM. Scholarly sunlit garden stillness, "
        "sparse acoustic tone, very soft dynamics, instrumental only, no vocals, no percussion."
    ),
    "isengard-dark": (
        "A tense, dark 20-second atmospheric vignette for low muted bowed double-bass ostinato "
        "and distant dark low brass fifths in D Locrian, 58 BPM. Brooding industrial shadow, "
        "restrained low volume, instrumental only, no vocals, no drums."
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


def call_lyria4(api_key: str, variant_id: str, prompt: str) -> bytes:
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
                raise RuntimeError(f"No audio block returned for {variant_id} (status={data.get('status')})")
            return base64.b64decode(audio_b64)
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < 3:
                wait = attempt * 6
                print(f"  [{variant_id}] HTTP {exc.code}, retrying in {wait}s...", flush=True)
                time.sleep(wait)
                continue
            raise RuntimeError(f"[{variant_id}] HTTP {exc.code}: {exc.reason}") from None
    raise RuntimeError(f"[{variant_id}] Exhausted retries")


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


def master_clip(raw_path: Path, dest_path: Path) -> None:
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
            str(dest_path),
        ],
        check=True,
    )


def process_one(api_key: str, variant_id: str, prompt: str) -> tuple[str, int, float]:
    RAW_CACHE.mkdir(parents=True, exist_ok=True)
    raw_path = RAW_CACHE / f"{variant_id}.mp3"
    dest_path = AUDIO_ROOT / variant_id / "vignette.mp3"

    if not raw_path.is_file() or raw_path.stat().st_size < 10_000:
        print(f"[GEN] {variant_id} via lyria-4...", flush=True)
        raw_bytes = call_lyria4(api_key, variant_id, prompt)
        raw_path.write_bytes(raw_bytes)
    else:
        print(f"[CACHE] {variant_id} reusing {raw_path.name}", flush=True)

    master_clip(raw_path, dest_path)
    size = dest_path.stat().st_size
    dur = probe_duration(dest_path)
    assert 30_000 <= size <= 650_000, f"{variant_id} size out of bounds: {size}"
    print(f"[OK] {variant_id} -> {dest_path.relative_to(ROOT)} ({size/1024:.1f} KiB, {dur:.1f}s)", flush=True)
    return variant_id, size, dur


def main() -> int:
    api_key = load_api_key()
    # Seed shire-light from prior test if present
    seed = Path("/tmp/test-shire-light-raw.mp3")
    RAW_CACHE.mkdir(parents=True, exist_ok=True)
    if seed.is_file() and not (RAW_CACHE / "shire-light.mp3").is_file():
        (RAW_CACHE / "shire-light.mp3").write_bytes(seed.read_bytes())

    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futs = [
            pool.submit(process_one, api_key, vid, prompt)
            for vid, prompt in VIGNETTES.items()
        ]
        for fut in concurrent.futures.as_completed(futs):
            results.append(fut.result())

    results.sort()
    total_bytes = sum(r[1] for r in results)
    print(f"\nGenerated & mastered {len(results)}/16 Lyria 4 vignettes ({total_bytes / (1024*1024):.2f} MiB total).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
