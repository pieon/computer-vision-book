"""ElevenLabs checks, no network. Run: python -m backend.clients.test_elevenlabs"""
import array
import json
import math
import os
import tempfile
import wave

from backend.clients import bedrock_gpt, elevenlabs
from backend.pipeline.book import sounds


class FakeSfx:
    def __init__(self):
        self.calls = []

    def convert(self, **kw):
        self.calls.append(kw)
        return iter([b"ID3", b"mp3"])


def test_generate():
    elevenlabs.FILE_DIR = tempfile.mkdtemp()
    fake = FakeSfx()
    elevenlabs._client = type("C", (), {"text_to_sound_effects": fake})()
    a = elevenlabs.generate("  gentle   rain on a window ", "loop")
    assert a["id"] == elevenlabs.sound_id("gentle rain on a window", "loop") and a["keyword"] == "gentle rain on a window"
    assert fake.calls[0]["loop"] is True and fake.calls[0]["text"].endswith(elevenlabs.TAIL["loop"])
    assert open(elevenlabs.download(a["id"]), "rb").read() == b"ID3mp3"
    assert elevenlabs.generate("gentle rain on a window", "loop") == a and len(fake.calls) == 1  # cached
    e = elevenlabs.generate("gentle rain on a window", "effect")
    assert e["id"] != a["id"] and "loop" not in fake.calls[1]
    assert elevenlabs.generate("", "effect") is None
    assert elevenlabs.download("el000000000000") is None and elevenlabs.download("../x") is None
    return fake


def test_page_path(fake):
    os.environ["SOUND_SOURCE"] = "elevenlabs"
    page = {"img": "p.png", "text": [{"Character": "Narrator", "Dialogue": "Papa knocked on the door."},
                                     {"Character": "Bram", "Dialogue": "Who?"}]}

    def fake_chat(messages, seed=None, max_tokens=512):
        assert messages[0]["content"] == sounds.DESCRIBE  # one call, no choosing
        return json.dumps({"setting": "a quiet cosy house", "lines": [
            {"line": 0, "sound": "knuckles knocking on a wooden door", "word": "knocked"},
            {"line": 1, "sound": "a voice", "word": "Who"}]})  # not the Narrator: dropped

    bedrock_gpt.chat = fake_chat
    got = sounds.page_sounds(page)
    assert got["setting"]["keyword"] == "a quiet cosy house" and list(got["lines"]) == ["0"]
    assert got["lines"]["0"]["word"] == "knocked"
    blocked = sounds.page_sounds(page, blocked=[got["lines"]["0"]["id"]])
    assert blocked["lines"] == {} and blocked["setting"]
    # too many: 3 kept, spread over the page
    many = {"img": "p.png", "text": [{"Character": "Narrator", "Dialogue": f"a bang {k}"} for k in range(7)]}
    bedrock_gpt.chat = lambda m, seed=None, max_tokens=512: json.dumps(
        {"setting": None, "lines": [{"line": k, "sound": f"bang {k}", "word": "bang"} for k in range(7)]})
    assert list(sounds.page_sounds(many)["lines"]) == ["0", "3", "6"]
    # Pick again (again = current ids): a fresh LLM call, and the same description is generated anew
    assert elevenlabs.sound_id("rain", "loop") == "el" + __import__("hashlib").sha1(f"{elevenlabs.MODEL_SFX}|loop|rain".encode()).hexdigest()[:12]
    assert elevenlabs.sound_id("rain", "loop", 1) != elevenlabs.sound_id("rain", "loop")
    seeds = []
    bedrock_gpt.chat = lambda m, seed=None, max_tokens=512: seeds.append(seed) or fake_chat(m)
    calls = len(fake.calls)
    same = sounds.page_sounds(page)
    assert same == got and len(fake.calls) == calls and seeds == [sounds.SEED]  # no again: cached, as before
    new = sounds.page_sounds(page, again=[got["setting"]["id"], got["lines"]["0"]["id"]])
    assert seeds[-1] is None and len(fake.calls) == calls + 2  # fresh reply; both sounds generated again
    assert new["setting"]["id"] != got["setting"]["id"] and new["lines"]["0"]["id"] != got["lines"]["0"]["id"]
    assert new["setting"]["keyword"] == got["setting"]["keyword"]
    back = sounds.page_sounds(page, again=[new["setting"]["id"]])  # pressed again: differs from the current one
    assert back["setting"]["id"] != new["setting"]["id"]
    bedrock_gpt.chat = fake_chat
    # generation failed (e.g. the plan's limit): None, so the page isn't saved as "no sound" and is picked again
    class Down:
        def convert(self, **kw):
            raise RuntimeError("429 too many requests")
    real = elevenlabs._client
    elevenlabs._client = type("C", (), {"text_to_sound_effects": Down()})()
    bedrock_gpt.chat = lambda m, seed=None, max_tokens=512: json.dumps({"setting": "a windy harbour, never made", "lines": []})
    assert sounds.page_sounds(page) is None
    bedrock_gpt.chat = lambda m, seed=None, max_tokens=512: json.dumps({"setting": None, "lines": []})
    assert sounds.page_sounds(page) == sounds.NONE  # nothing to sound: saved as empty, as before
    elevenlabs._client = real
    os.environ["SOUND_SOURCE"] = "freesound"
    assert sounds.source().__name__.endswith("freesound")


class FakeSpeech:
    """text_to_speech: plays the given PCM replies in turn (16-bit, 24 kHz)."""
    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def convert(self, voice_id, **kw):
        self.calls.append({"voice_id": voice_id, **kw})
        return iter([self.replies.pop(0)])


SILENT = array.array("h", [0] * 2400).tobytes()
TONE = array.array("h", [int(8000 * math.sin(i / 5)) for i in range(2400)]).tobytes()


def test_speech():
    from backend.routes import tts
    elevenlabs.TTS_DIR = tempfile.mkdtemp()
    fake = FakeSpeech(TONE)
    elevenlabs._client = type("C", (), {"text_to_speech": fake})()
    path = elevenlabs.clip(" Hello there. ", "vid123")
    with wave.open(path) as w:
        assert path.endswith(".wav") and w.getframerate() == 24000 and w.readframes(2400) == TONE
    assert fake.calls == [{"voice_id": "vid123", "text": "Hello there.", "model_id": elevenlabs.MODEL_TTS,
                           "output_format": "pcm_24000"}]
    assert elevenlabs.clip("Hello there.", "vid123") == path and len(fake.calls) == 1  # cached
    tts.ELEVEN["umbriel"] = "vid123"
    try:
        assert tts.clip_path("Hello there.", "Umbriel") == path
        assert tts.clip_path("Hello there.", "Puck") != path  # not mapped: Vertex
        assert tts.loudness(path) > tts.QUIET_DB
        # silent, then audio: made again, the audio kept
        fake = FakeSpeech(SILENT, TONE)
        elevenlabs._client = type("C", (), {"text_to_speech": fake})()
        again = tts.clip("Silent once.", "Umbriel")
        assert len(fake.calls) == 2 and tts.loudness(again) > tts.QUIET_DB
        assert tts.clip("Silent once.", "Umbriel") == again and len(fake.calls) == 2  # cached, not checked again
        # silent twice: an error, nothing kept
        fake = FakeSpeech(SILENT, SILENT)
        elevenlabs._client = type("C", (), {"text_to_speech": fake})()
        try:
            tts.clip("Always silent.", "Umbriel")
            assert False, "should raise"
        except RuntimeError:
            pass
        assert len(fake.calls) == 2 and not os.path.exists(tts.clip_path("Always silent.", "Umbriel"))
        # redo: the clip is dropped, a second redo is fine
        tts.redo("Silent once.", "Umbriel")
        assert not os.path.exists(again)
        tts.redo("Silent once.", "Umbriel")
    finally:
        del tts.ELEVEN["umbriel"]


def test_quiet():
    """A too-quiet sound is logged and kept: one generation, no retry."""
    elevenlabs.FILE_DIR = tempfile.mkdtemp()
    real = elevenlabs.level_db
    try:
        for level in (-70, -30, None):  # quiet, fine, can't measure (no ffmpeg)
            fake = FakeSfx()
            elevenlabs._client = type("C", (), {"text_to_sound_effects": fake})()
            elevenlabs.level_db = lambda mp3: level
            got = elevenlabs.generate(f"a test sound {level}", "effect")
            assert len(fake.calls) == 1 and open(elevenlabs.download(got["id"]), "rb").read() == b"ID3mp3"
    finally:
        elevenlabs.level_db = real

if __name__ == "__main__":
    test_page_path(test_generate())
    test_quiet()
    test_speech()
    print("ok elevenlabs")
