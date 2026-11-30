"""Read-aloud audio: GET /tts?text=...&voice=... -> WAV. Each clip is generated once, then served from output/tts/."""
from fastapi import APIRouter, HTTPException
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
# revalidate by ETag: the clip changes when a voice moves between Vertex and ElevenLabs
HEADERS = {"Cache-Control": "no-cache"}


def clip_path(text, voice=vertex.VOICE):
    """Where the clip of `text` in agent voice `voice` (a Vertex name, e.g. "Aoede") is cached."""
    el = ELEVEN.get(voice.lower())
    return elevenlabs.clip_path(text, el) if el else vertex.clip_path(text, voice)


def clip(text, voice=vertex.VOICE):
    """The clip's path, generated if missing (raises on failure)."""
    el = ELEVEN.get(voice.lower())
    return elevenlabs.clip(text, el) if el else vertex.clip(text, voice)


@router.get("/tts")
def tts(text: str, voice: str = vertex.VOICE):
    text = text.strip()
    if not text:
        raise HTTPException(400, "empty text")
    voice = VOICES.get(voice.lower())
    if not voice:
        raise HTTPException(400, "unknown voice")
    try:  # ponytail: the cache never shrinks
        path = clip(text, voice)  # narrator lines are pre-made at scan time
    except Exception as e:
        raise HTTPException(502, f"TTS failed: {e}") from e
    return FileResponse(path, media_type="audio/mpeg" if path.endswith(".mp3") else "audio/wav", headers=HEADERS)
