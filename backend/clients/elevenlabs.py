"""ElevenLabs sound generation: the same find/download as freesound.py, but generated from a description.
On with SOUND_SOURCE=elevenlabs; needs ELEVENLABS. MP3s are cached in output/sfx/ by a hash of the prompt.
Also speech for the voice agents routes/tts.py maps to ElevenLabs (clip), cached in output/tts/el/."""
import array
import hashlib
import io
import math
import os
import re
import shutil
import subprocess
import threading
import wave

from elevenlabs.client import ElevenLabs

from backend.config import ROOT  # also loads .env

FILE_DIR = os.path.join(ROOT, "output", "sfx") # shared with Freesound
TTS_DIR = os.path.join(ROOT, "output", "tts", "el")
MODEL_TTS = "eleven_v4_turbo"
MODEL_SFX = "eleven_text_to_sound_v3"  # v2 is deprecated (removed March 2027); same price
ID = re.compile(r"^el[0-9a-f]{12}$")
# added to every prompt
# "clearly audible": "quiet"/"soft" descriptions otherwise come out near-silent (-70 dB, below what the player can lift)
TAIL = {"loop": " Ambience for a gentle children's story, clearly audible at a normal listening level. No voices, no speech, no music.",
        "effect": " One clear sound effect for children's story, clearly audible at a normal listening level. No voices, no music."}
# generations at once: the plan's limit (429 above it); raise after upgrading
CONCURRENT = 4
_slots = threading.BoundedSemaphore(CONCURRENT)
LOOP_SECONDS = 30 # the API's max; loop=True repeats seamlessly
EFFECT_SECONDS = 3  # every effect is made this long (40 credits/s); long ones ran over the next line
_client = None


def sound_id(prompt, kind, take=0):
    """take > 0: another generation of the same prompt; the model is in the key, so a new model makes new sounds"""
    length = f"|{EFFECT_SECONDS}s" if kind == "effect" else ""  # a new length makes new effects; loops keep their ids
    key = f"{MODEL_SFX}|{kind}{length}|{prompt}" + (f"|{take}" if take else "")
    return "el" + hashlib.sha1(key.encode()).hexdigest()[:12]


# A sound this quiet (dB of its loud part) is logged: lifting it to the player's level brings up a buzz.
# Normal sounds are about -28; the near-silent ones were -50 to -74.
QUIET_DB = -50
_ffmpeg = shutil.which("ffmpeg")


def level_db(mp3):
    """Level of an MP3's loud part in dB: RMS of its loudest fifth of 50 ms windows (as the player measures it).
    None without ffmpeg or if it can't be decoded: then the sound is kept as is.
    ponytail: needs ffmpeg on the server; without it there's no quiet check"""
    if not _ffmpeg:
        return None
    try:
        raw = subprocess.run([_ffmpeg, "-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", "22050", "-f", "s16le", "pipe:1"],
                             input=mp3, capture_output=True, timeout=30, check=True).stdout
    except (subprocess.SubprocessError, OSError):
        return None
    s = array.array("h", raw[:len(raw) // 2 * 2])
    size = 1102
    wins = sorted((sum(v * v for v in s[i:i + size]) / size for i in range(0, len(s) - size + 1, size)), reverse=True)
    if not wins:
        return None
    top = wins[:max(1, len(wins) // 5)]
    return 20 * math.log10(max(math.sqrt(sum(top) / len(top)), 1) / 32768)


def _path(sid):
    return os.path.join(FILE_DIR, f"{sid}.mp3")


def generate(prompt, kind, take=0):
    """Sound for `prompt`, kind 'loop' or 'effect'; generated once, then cached. None on failure.
    take > 0: a new generation of the same prompt, cached under its own id."""
    global _client
    prompt = " ".join(str(prompt or "").split())
    if not prompt:
        return None
    sid = sound_id(prompt, kind, take)
    sound = {"keyword": prompt, "id": sid, "name": "generated", "user": "ElevenLabs", "license": "ElevenLabs terms",
             "duration": LOOP_SECONDS if kind == "loop" else EFFECT_SECONDS}
    path = _path(sid)
    if os.path.isfile(path):
        return sound
    try:
        _connect()
        extra = {"loop": True, "duration_seconds": LOOP_SECONDS} if kind == "loop" else {"duration_seconds": EFFECT_SECONDS}
        with _slots:
            audio = _client.text_to_sound_effects.convert(text=prompt + TAIL[kind], model_id=MODEL_SFX,
                                                          prompt_influence=0.5, output_format="mp3_44100_128", **extra)
            data = b"".join(audio)
        db = level_db(data)
        if db is not None and db < QUIET_DB:  # kept: the player still lifts it (scripts/louder_sounds.py lists them)
            print(f"elevenlabs: {kind} {prompt[:50]!r} came out quiet ({db:.0f} dB)", flush=True)
    except Exception as e:
        print(f"elevenlabs: {kind} {prompt!r} failed: {e!r}", flush=True)
        return None
    os.makedirs(FILE_DIR, exist_ok=True)
    part = f"{path}.{threading.get_ident()}.part"  # a half-written file is never served
    with open(part, "wb") as f:
        f.write(data)
    os.replace(part, path)
    return sound


def _connect():
    global _client
    _client = _client or ElevenLabs(api_key=os.environ["ELEVENLABS"])
    return _client


def clip_path(text, voice_id):
    """Where the speech clip of `text` (stripped) in ElevenLabs voice `voice_id` is cached."""
    key = hashlib.sha256(f"{MODEL_TTS}|{voice_id}|{text.strip()}".encode()).hexdigest()
    return os.path.join(TTS_DIR, key[:2], key + ".wav")


def clip(text, voice_id):
    """The cached speech clip's path, generated if missing (raises on failure, like vertex.clip)."""
    path = clip_path(text, voice_id)
    if not os.path.exists(path):
        with _slots:  # shares the plan's limit with sound generation
            audio = _connect().text_to_speech.convert(voice_id=voice_id, text=text.strip(), model_id=MODEL_TTS,
                                                      output_format="pcm_24000")  # WAV, so routes/tts.py can check it isn't silent
            pcm = b"".join(audio)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:  # 16-bit mono, as vertex.speak
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(24000)
            w.writeframes(pcm)
        data = buf.getvalue()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        part = f"{path}.{threading.get_ident()}.part"
        with open(part, "wb") as f:
            f.write(data)
        os.replace(part, path)
    return path


def find(keyword, kind):
    """A sound for a fixed keyword (the reader's cues), or None."""
    return generate(keyword, kind)


def download(sid):
    """A generated sound's path, or None: sounds are generated when picked, so there's nothing to fetch."""
    path = _path(sid)
    return path if ID.match(sid) and os.path.isfile(path) else None
