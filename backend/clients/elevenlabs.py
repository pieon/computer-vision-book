"""ElevenLabs sound generation: the same find/download as freesound.py, but generated from a description.
On with SOUND_SOURCE=elevenlabs; needs ELEVENLABS. MP3s are cached in output/sfx/ by a hash of the prompt.
Also speech for the voice agents routes/tts.py maps to ElevenLabs (clip), cached in output/tts/el/."""
import hashlib
import io
import os
import re
import threading
import wave

from elevenlabs.client import ElevenLabs

from backend.config import ROOT  # also loads .env

FILE_DIR = os.path.join(ROOT, "output", "sfx") # shared with Freesound
TTS_DIR = os.path.join(ROOT, "output", "tts", "el")
MODEL_TTS = "eleven_v4_turbo"
ID = re.compile(r"^el[0-9a-f]{12}$")
# added to every prompt
TAIL = {"loop": " Soft, calm ambience for a gentle children's story. No voices, no speech, no music.",
        "effect": " One short, clear sound, gentle for a children's story. No voices, no music."}
# generations at once: the plan's limit (429 above it); raise after upgrading
CONCURRENT = 4
_slots = threading.BoundedSemaphore(CONCURRENT)
LOOP_SECONDS = 30 # the API's max; loop=True repeats seamlessly
_client = None


def sound_id(prompt, kind):
    return "el" + hashlib.sha1(f"{kind}|{prompt}".encode()).hexdigest()[:12]


def _path(sid):
    return os.path.join(FILE_DIR, f"{sid}.mp3")


def generate(prompt, kind):
    """Sound for `prompt`, kind 'loop' or 'effect'; generated once, then cached. None on failure."""
    global _client
    prompt = " ".join(str(prompt or "").split())
    if not prompt:
        return None
    sid = sound_id(prompt, kind)
    sound = {"keyword": prompt, "id": sid, "name": "generated", "user": "ElevenLabs", "license": "ElevenLabs terms",
             "duration": LOOP_SECONDS if kind == "loop" else None}
    path = _path(sid)
    if os.path.isfile(path):
        return sound
    try:
        _connect()
        extra = {"loop": True, "duration_seconds": LOOP_SECONDS} if kind == "loop" else {}
        with _slots:
            audio = _client.text_to_sound_effects.convert(text=prompt + TAIL[kind], model_id="eleven_text_to_sound_v2",
                                                          prompt_influence=0.5, output_format="mp3_44100_128", **extra)
            data = b"".join(audio)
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
