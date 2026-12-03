"""Read-aloud audio: GET /tts?text=...&voice=... -> WAV. Each clip is generated once, then served from output/tts/.
DELETE /tts?text=...&voice=... drops a bad clip, so the next GET makes a new one."""
import array
import io
import math
import os
import wave

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse

from backend.clients import elevenlabs, vertex

router = APIRouter()
# voices the reader can pick, lowercase -> Vertex name
VOICES = {v.lower(): v for v in ("Aoede", "umbriel", "puck", "Enceladus", "zephyr", "iapetus", "kore")}
# agents that speak with ElevenLabs: voice key (lowercase) -> ElevenLabs voice ID; remove a line to go back to Vertex
ELEVEN = {
    # "umbriel": "<voice id>",
    "kore": "Nggzl2QAXh3OijoXD116",
    "umbriel": "XjGYkUkzth8BPs29fmcV",
    "puck": "vGQNBgLaiM3EdZtxIiuY"
}
# always refetch: the clip changes when a voice moves between Vertex and ElevenLabs, is redone, or the
# voice processing below is retuned
# ponytail: no ETag, so a line is re-downloaded each play (~50 KB per second of audio); add one if bandwidth matters
HEADERS = {"Cache-Control": "no-cache"}
QUIET_DB = -40  # average level of a silent clip; normal ones are about -17 to -19 dBFS, a silent one was -50
# Voice processing on serve (voiced): compress loud syllables, then raise the whole clip. Tune by ear.
THRESHOLD_DB = -24  # squash above this (10 ms RMS)
RATIO = 3
TARGET_DB = -16  # clip RMS after makeup gain (raw clips are about -18)
PEAK_DB = -1  # never louder than this


def loudness(path):
    """Average level of a 16-bit WAV in dBFS (-inf-ish for silence)."""
    with wave.open(path) as w:
        samples = array.array("h", w.readframes(w.getnframes()))
    rms = math.sqrt(sum(x * x for x in samples) / len(samples)) if samples else 0
    return 20 * math.log10(max(rms, 1) / 32768)


def _slide(f, v, n):
    """Centered moving `f` (np.max, np.min, np.mean) of `v` over `n` samples, same length."""
    return f(sliding_window_view(np.pad(v, (n // 2, n - 1 - n // 2), mode="edge"), n), axis=-1)


def voiced(path):
    """The 16-bit WAV at `path` compressed (THRESHOLD_DB, RATIO), levelled to TARGET_DB RMS and limited to PEAK_DB,
    as WAV bytes. The smoothing is centered, so it looks a little ahead: the gain is already down when a loud
    syllable or a consonant's peak starts, and nothing is cut from the start."""
    with wave.open(path) as w:
        params = w.getparams()
        x = np.frombuffer(w.readframes(params.nframes), "<i2").astype(np.float64) / 32768
    if not x.size:
        with open(path, "rb") as f:
            return f.read()
    ms = lambda t: max(1, params.framerate * t // 1000)  # noqa: E731
    level = 10 * np.log10(_slide(np.mean, x * x, ms(10)) + 1e-10)  # 10 ms RMS, dB
    cut = np.maximum(level - THRESHOLD_DB, 0) * (1 - 1 / RATIO)  # dB to take off
    y = x * 10 ** (-_slide(np.mean, cut, ms(50)) / 20)  # compressor, smoothed over 50 ms
    y *= 10 ** (TARGET_DB / 20) / max(np.sqrt(np.mean(y * y)), 1e-6)  # makeup gain
    # limiter: turn down only the few ms around a peak over PEAK_DB; min then mean never exceeds the needed cut
    need = np.minimum(1, 10 ** (PEAK_DB / 20) / np.maximum(_slide(np.max, np.abs(y), ms(5)), 1e-9))
    y *= _slide(np.mean, _slide(np.min, need, ms(5)), ms(5))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setparams(params)
        w.writeframes((y * 32767).astype("<i2").tobytes())
    return buf.getvalue()


def clip_path(text, voice=vertex.VOICE):
    """Where the clip of `text` in agent voice `voice` (a Vertex name, e.g. "Aoede") is cached."""
    el = ELEVEN.get(voice.lower())
    return elevenlabs.clip_path(text, el) if el else vertex.clip_path(text, voice)


def clip(text, voice=vertex.VOICE):
    """The clip's path, generated if missing (raises on failure). A new clip that came back silent is made once more,
    and never kept."""
    path = clip_path(text, voice)
    if os.path.exists(path):
        return path  # checked when it was made
    el = ELEVEN.get(voice.lower())
    for _ in range(2):
        path = elevenlabs.clip(text, el) if el else vertex.clip(text, voice)
        level = loudness(path)
        if level > QUIET_DB:
            return path
        os.remove(path)
        print(f"tts: silent clip ({level:.0f} dB) for {voice} {text[:40]!r}, dropped", flush=True)
    raise RuntimeError("came back silent twice")


def _checked(text, voice):
    """The stripped text and the Vertex voice name, or a 400."""
    text = text.strip()
    if not text:
        raise HTTPException(400, "empty text")
    voice = VOICES.get(voice.lower())
    if not voice:
        raise HTTPException(400, "unknown voice")
    return text, voice


@router.get("/tts")
def tts(text: str, voice: str = vertex.VOICE):
    text, voice = _checked(text, voice)
    try:  # ponytail: the cache never shrinks
        path = clip(text, voice)  # narrator lines are pre-made at scan time
    except Exception as e:
        raise HTTPException(502, f"TTS failed: {e}") from e
    if path.endswith(".mp3"):
        return FileResponse(path, media_type="audio/mpeg", headers=HEADERS)
    return Response(voiced(path), media_type="audio/wav", headers=HEADERS)  # raw clip stays on disk


@router.delete("/tts", status_code=204)
def redo(text: str, voice: str = vertex.VOICE):
    """Drop the clip of this line (if any), so the next GET makes a new one."""
    text, voice = _checked(text, voice)
    try:
        os.remove(clip_path(text, voice))
    except FileNotFoundError:
        pass
    return Response(status_code=204)
