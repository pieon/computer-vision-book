import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from backend.clients import bedrock_gpt, elevenlabs, freesound
from backend.config import IMG_DIR
from backend.db import books, deleted, lock
from backend.pipeline.ocr import jpeg_data_url
from backend.routes import tts

NONE = {"setting": None, "lines": {}}
SEED = 7 # same page, same seed: usually the same picks

KEYWORDS = """You add sound effects to a children's picture book read aloud. You get the narrator's lines of one page,
each with its line number, and usually a photo of the page with its illustration. Reply with JSON:
{"setting": <string or null>, "lines": [{"line": <number>, "sound": <string>, "word": <string>}]}
- setting: a background sound for the whole page: any recognisable place, indoors or out, or weather ("sea waves",
  "rain", "busy street", "quiet house", "kitchen", "classroom", "park birds", "crackling fireplace"). Use the
  illustration as well as the text: where the picture shows the scene is, even when the words don't say. null only
  for title, author, dedication or copyright pages, or when neither the words nor the picture show a place.
- lines: every line where it describes emotion or actions that would make noise (walking,
  running, a door closing, eating, pouring, wind, a car passing, an animal). At most one per line; skip the rest.
- sound: Naming the sound itself, specific (Door crashing in, Monkeys’ excited howling, Creaky light fixature swaying side to side).
- word: the word(s) in that line that describing emotions or actions. ("Barged in", "Exhaustedly")"""

# KEYWORDS for ElevenLabs: descriptions instead of search words
MAX_EFFECTS = 3 # max line effects per page (ElevenLabs)
DESCRIBE = f"""You add sound effects to a children's picture book read aloud. You get the narrator's lines of one page,
each with its line number, and usually a photo of the page with its illustration. Reply with JSON:
{{"setting": <string or null>, "lines": [{{"line": <number>, "sound": <string>, "word": <string>}}]}}
- setting: a background sound for the whole page, described in one short sentence for a sound generator: the place's layered
  ambience and mood ("sea waves lapping and washing on a sandy beach, seagulls calling, wind blowing"). Any recognisable
  place, indoors or out, or weather. Use the illustration as well as the text: where the picture shows the scene is,
  even when the words don't say. null only for title, author, dedication or copyright pages, or when neither the
  words nor the picture show a place.
- Say what can be heard, never how loud: no "quiet", "soft", "faint", "hushed", "gentle", "light", "distant",
  "muffled" or "still" (the volume is set when playing; these words make the generator near-silent). Even a calm room
  is the sounds in it ("an old clock ticking, a fridge humming, rain on the window").
- lines: at most {MAX_EFFECTS} per page, at most one per line: lines whose action or emotion you could hear (someone
  barging in, a door crashing open, stomping off in a huff, flopping down exhausted, monkeys howling with excitement,
  a light fixture creaking as it sways, footsteps, pouring, wind, an animal). Pick the most vivid ones, spread over
  the page (start, middle, end), not bunched on neighbouring lines. Fewer is fine; none if nothing could be heard.
- sound: one sentence for a sound generator describing only that single sound, carrying the line's action and
  emotion: what makes it, on what, and how ("a wooden door crashing open hard against a wall", "a group of monkeys
  howling and chattering excitedly", "an old light fixture creaking as it sways slowly side to side", "heavy
  tired footsteps dragging across a wooden floor"), with no volume words, as for setting. No scene around it, no
  music, no human speech or singing: the
  narrator reads the people.
- word: the word or short phrase in that line where the sound happens, the action or emotion word itself, copied
  exactly as it appears in the line ("barged in", "exhaustedly")."""

# Choose prompt for Freesound API only to decide whether the chosen sound is appropriate
CHOOSE = """You choose sound effects for a children's picture book read aloud. For each slot you get the moment it is
for and numbered Freesound search results (name, tags, description, seconds). Reply with JSON:
{"setting": <result id or null>, "lines": {"<line number>": <result id or null>}}
Pick the result that sounds most like that moment in a gentle children's book. Never pick anything scary, violent or
dramatic (death, dying, screams, horror, gore, blood, weapons, war, monsters), anything from games, sci-fi or cartoons
with synthetic sounds, music, or any human voice (speech, words, singing, crying, laughing, moaning, breathing): the
narrator already reads the people. null if none fits well."""


def source():
    """The module sounds come from: elevenlabs with SOUND_SOURCE=elevenlabs in .env, else freesound."""
    return elevenlabs if os.environ.get("SOUND_SOURCE", "").strip().lower() == "elevenlabs" else freesound


def _choose(slots, seed):
    """slots: {"setting" or "<line>": (moment text, [candidates])} -> {slot: chosen candidate or None}."""
    def show(c):
        return {"id": c["id"], "name": c["name"], "tags": c["tags"], "description": c["description"], "seconds": round(c["duration"], 1)}
    ask = {s: {"moment": moment, "results": [show(c) for c in found]} for s, (moment, found) in slots.items()}
    reply = json.loads(bedrock_gpt.chat([{"role": "system", "content": CHOOSE},
                                         {"role": "user", "content": json.dumps(ask, ensure_ascii=False)}],
                                        seed=seed, max_tokens=4000))
    picks = {"setting": reply.get("setting"), **{str(k): v for k, v in (reply.get("lines") or {}).items()}}
    chosen = {}
    for s, (_, found) in slots.items():
        by_id = {c["id"]: c for c in found}
        try:
            chosen[s] = by_id.get(int(picks.get(s)))
        except (TypeError, ValueError):  # null, or not an id: none fits
            chosen[s] = None
    return chosen


def page_sounds(page, blocked=(), image=None, again=()):
    """Pick a page's sounds from its Narrator lines; NONE if there's nothing to sound,
    None if picking failed (LLM or sound generation), so nothing is saved and the page is picked again later.
    blocked: ids not to use; image: the page photo, for the background.
    again: the page's current sound ids (Pick again): a fresh LLM reply, and none of these come back."""
    narrated = {i: l["Dialogue"] for i, l in enumerate(page.get("text", [])) if l["Character"] == "Narrator"}
    has_image = bool(image and os.path.isfile(image))
    if not narrated and not has_image:
        return NONE
    again = set(again)
    blocked = set(blocked) | (again if source() is not elevenlabs else set())  # Freesound: other candidates
    seed = None if again else SEED
    generated = source() is elevenlabs
    try:
        # no narrator text: the background comes from the picture alone (no line effects)
        listed = "\n".join(f"{i}: {d}" for i, d in narrated.items()) or "(No narrator lines on this page: use the picture.)"
        content = listed
        if image and os.path.isfile(image):  # the page photo as JPEG, same as the follow-up questions send it
            # ponytail: 1024px long side
            content = [{"type": "text", "text": listed}, {"type": "image_url", "image_url": {"url": jpeg_data_url(image, max_side=1024)}}]
        reply = json.loads(bedrock_gpt.chat([{"role": "system", "content": DESCRIBE if generated else KEYWORDS},
                                             {"role": "user", "content": content}], seed=seed, max_tokens=4000))
        if generated:
            return _generate(reply, narrated, blocked, again)
        slots, words = {}, {}
        setting = reply.get("setting")
        if setting:
            slots["setting"] = (f"background of the whole page: {setting}. Page: {' '.join(narrated.values())}",
                                [c for c in freesound.candidates(setting, "loop") if c["id"] not in blocked])
        for item in reply.get("lines") or []:
            try:
                i, word = int(item["line"]), str(item["word"]).strip()
            except (KeyError, TypeError, ValueError):
                continue
            # Narrator lines only, one sound each, a word in the line
            if i not in narrated or str(i) in slots or not word or word.lower() not in narrated[i].lower():
                continue
            found = [c for c in freesound.candidates(item.get("sound"), "effect") if c["id"] not in blocked]
            if found:
                slots[str(i)] = (f"{item.get('sound')} — in the line: {narrated[i]}", found)
                words[str(i)] = word
        slots = {s: v for s, v in slots.items() if v[1]}
        chosen = _choose(slots, seed) if slots else {}
    except Exception as e:
        print(f"  sounds: failed for {page.get('img')}: {e!r}", flush=True)
        return None
    return {"setting": chosen.get("setting"),
            "lines": {s: {**c, "word": words[s]} for s, c in chosen.items() if s != "setting" and c}}


def _generate(reply, narrated, blocked, again=()):
    """page_sounds for ElevenLabs: generate each described sound, skipping blocked ones; None if one failed.
    A sound that's one of `again` (the same description as before) is generated anew."""
    failed = []

    def make(prompt, kind):
        s = elevenlabs.generate(prompt, kind)
        for take in range(1, 4):
            if not s or s["id"] not in again:
                break
            s = elevenlabs.generate(prompt, kind, take)  # cached per take; always differs from the current one
        if prompt and not s:
            failed.append(prompt)  # described but not made: retry later, rather than save "no sound"
        return s if s and s["id"] not in blocked else None

    ok = {}
    for item in reply.get("lines") or []:
        try:
            i, word = int(item["line"]), str(item["word"]).strip()
        except (KeyError, TypeError, ValueError):
            continue
        # same rules as page_sounds
        if i in narrated and i not in ok and word and word.lower() in narrated[i].lower():
            ok[i] = (item.get("sound"), word)
    # keep MAX_EFFECTS, evenly spaced
    order = sorted(ok)
    if len(order) > MAX_EFFECTS:
        order = [order[round(k * (len(order) - 1) / (MAX_EFFECTS - 1))] for k in range(MAX_EFFECTS)]
    # elevenlabs.CONCURRENT caps the calls
    jobs = {"setting": (reply.get("setting"), "loop"), **{str(i): (ok[i][0], "effect") for i in order}}
    with ThreadPoolExecutor(len(jobs)) as pool:
        made = dict(zip(jobs, pool.map(lambda j: make(*j), jobs.values())))
    if failed:  # the made ones are cached, so the retry only pays for these
        print(f"  sounds: {len(failed)} not generated, page left to pick again", flush=True)
        return None
    return {"setting": made["setting"],
            "lines": {str(i): {**made[str(i)], "word": ok[i][1]} for i in order if made[str(i)]}}


def other_sound(old, kind, blocked):
    """Another sound for `old`'s description (Edit Book's per-sound Redo), none of `blocked`; None if there's none.
    ElevenLabs: a new take of the same prompt. Freesound: the next search result."""
    if str(old["id"]).startswith("el"):
        take = next((t for t in range(1, 50) if elevenlabs.sound_id(old["keyword"], kind, t) not in blocked), None)
        return take and elevenlabs.generate(old["keyword"], kind, take)
    # ponytail: next result in search order, no LLM choosing; run _choose on the rest if picks sound off
    return next((c for c in freesound.candidates(old["keyword"], kind) if c["id"] not in blocked), None)


def set_page_sounds(book_id, img, text, again=False):
    """Pick and store sounds for page `img`, unless it changed meanwhile. Returns them, or None if it changed.
    Raises if picking failed: nothing is stored, so "pick sounds for pages without them" tries it again.
    again (Pick again): different sounds from the page's current ones."""
    start = time.perf_counter()
    doc = books.find_one({"_id": book_id}, {"blockedSounds": 1, "book": 1}) or {}
    current = []
    if again:
        page = next((p for p in doc["book"][0]["Book"]["Pages"].values() if p["img"] == img), {}) if doc else {}
        had = page.get("sounds") or {}
        current = [s["id"] for s in [had.get("setting"), *(had.get("lines") or {}).values()] if s]
    sounds = page_sounds({"img": img, "text": text}, doc.get("blockedSounds", []),
                         os.path.join(IMG_DIR, book_id, os.path.basename(img)), again=current)
    if sounds is None:
        print(f"book {book_id} sounds {img}: failed, not saved | {time.perf_counter() - start:.1f}s", flush=True)
        raise RuntimeError("couldn't pick sounds")
    with lock:
        doc = books.find_one({"_id": book_id}, {"book": 1}) if book_id not in deleted else None
        pages = doc["book"][0]["Book"]["Pages"] if doc else {}
        key = next((k for k, p in pages.items() if p["img"] == img and p["text"] == text), None)
        if key:  # Cover / PageOne...: no . or $, safe in the dotted path
            books.update_one({"_id": book_id}, {"$set": {f"book.0.Book.Pages.{key}.sounds": sounds}})
    # downloaded now, so they're ready before playing
    threading.Thread(target=download_all, args=([sounds["setting"], *sounds["lines"].values()],), daemon=True).start()
    n = len(sounds["lines"])
    print(f"book {book_id} sounds {img}: setting {sounds['setting'] and sounds['setting']['keyword']!r}, "
          f"{n} line effect{'s' * (n != 1)}{'' if key else ' (page changed meanwhile: not saved)'} "
          f"| {time.perf_counter() - start:.1f}s", flush=True)
    return sounds if key else None


def download_all(picked):
    """Download each picked sound's MP3; failures are only printed"""
    for s in picked:
        if not s or not isinstance(s["id"], int):  # generated sounds (ElevenLabs) are saved already
            continue
        try:
            freesound.download(s["id"])
        except Exception as e:
            print(f"  sounds: download of {s['id']} failed: {e!r}", flush=True)


# Speakers with a default voice, so their clips can be made while processing
VOICED = ("Narrator", "Onomatopoeia")
_voicing = threading.BoundedSemaphore(8) # Vertex calls at once from processing


def voiced_lines(text):
    return [l["Dialogue"] for l in text if l["Character"] in VOICED and l["Dialogue"].strip()]


def voice_page(text):
    """Make the clips of a page's narrator lines in the default voice (tts.clip caches them)."""
    def one(line):
        with _voicing:
            try:
                tts.clip(line)
            except Exception as e:  # made on demand while reading instead
                print(f"  voice: {line[:40]!r} failed: {e!r}", flush=True)
    lines = voiced_lines(text)
    if lines:
        with ThreadPoolExecutor(len(lines)) as pool:
            list(pool.map(one, lines))


def _pick_quietly(book_id, img, text):
    """set_page_sounds for a background thread: a failure is already logged, and the page stays unpicked."""
    try:
        set_page_sounds(book_id, img, text)
    except RuntimeError:
        pass


def prepare_later(book_id, page):
    """A scanned page's sounds and narrator clips, in the background"""
    threading.Thread(target=_pick_quietly, args=(book_id, page["img"], page["text"]), daemon=True).start()
    threading.Thread(target=voice_page, args=(page["text"],), daemon=True).start()


def pick_later(book_id, page):
    """set_page_sounds for this page in the background."""
    threading.Thread(target=_pick_quietly, args=(book_id, page["img"], page["text"]), daemon=True).start()
