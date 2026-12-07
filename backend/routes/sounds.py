"""Sound effect routes: pick, review and remove page sounds; the reader's cues; serve sound files."""
from fastapi import APIRouter, HTTPException, Path, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from backend.clients import elevenlabs, freesound
from backend.db import BOOK_ID, books, lock
from backend.pipeline.book.sounds import other_sound, set_page_sounds, source

router = APIRouter()
CUES = {"turn": "page turn", "end": "magic chime", "ask": "curious hmm"}  # Book.jsx: page turned, book done, "see the book"
PAGE_KEY = r"^(Cover|Page[A-Za-z]+)$"  # no . or $: safe in a dotted Mongo path
SLOT = r"^(setting|[0-9]{1,3})$"  # the background, or a line index


def _page(book_id, key):
    doc = books.find_one({"_id": book_id}, {"book": 1})
    page = doc and doc["book"][0]["Book"]["Pages"].get(key)
    if not page:
        raise HTTPException(404, "no such page")
    return page


@router.post("/books/{book_id}/sounds")
async def pick_book_sounds(book_id: str = Path(pattern=BOOK_ID), all: bool = False):
    """Pick sounds for pages without them (all=true: every page). Replies {"picked": n, "failed": n};
    a failed page stays without sounds, so calling again retries it."""
    doc = books.find_one({"_id": book_id}, {"book": 1})
    if not doc:
        raise HTTPException(404, "no such book")
    todo = [p for p in doc["book"][0]["Book"]["Pages"].values() if all or "sounds" not in p]
    failed = 0
    for p in todo:
        try:
            await run_in_threadpool(set_page_sounds, book_id, p["img"], p["text"])
        except RuntimeError:
            failed += 1
    return {"picked": len(todo) - failed, "failed": failed}


@router.post("/books/{book_id}/pages/{key}/sounds")
async def pick_page_sounds(book_id: str = Path(pattern=BOOK_ID), key: str = Path(pattern=PAGE_KEY)):
    """Edit Book's "Pick again": pick this page's sounds now (a few seconds) and reply with them."""
    page = _page(book_id, key)
    try:
        sounds = await run_in_threadpool(set_page_sounds, book_id, page["img"], page["text"], True)
    except RuntimeError as e:
        raise HTTPException(502, f"{e}; try again") from e
    if sounds is None:
        raise HTTPException(409, "the page changed meanwhile; try again")
    return sounds


@router.post("/books/{book_id}/pages/{key}/sounds/{slot}")
async def redo_sound(book_id: str = Path(pattern=BOOK_ID), key: str = Path(pattern=PAGE_KEY), slot: str = Path(pattern=SLOT)):
    """Edit Book's per-sound Redo: another sound for this slot's description; the old one is blocked for this book.
    Replies with the page's sounds."""
    sounds = _page(book_id, key).get("sounds") or {"setting": None, "lines": {}}
    old = sounds["setting"] if slot == "setting" else sounds["lines"].get(slot)
    if not old:
        raise HTTPException(404, "no such sound")
    blocked = set((books.find_one({"_id": book_id}, {"blockedSounds": 1}) or {}).get("blockedSounds", [])) | {old["id"]}
    new = await run_in_threadpool(other_sound, old, "loop" if slot == "setting" else "effect", blocked)
    if not new:
        raise HTTPException(502, "couldn't find another sound; try again")
    if slot != "setting":
        new = {**new, "word": old["word"]}
    with lock:
        sounds = _page(book_id, key).get("sounds") or {"setting": None, "lines": {}}
        now = sounds["setting"] if slot == "setting" else sounds["lines"].get(slot)
        if not now or now["id"] != old["id"]:
            raise HTTPException(409, "the page's sounds changed meanwhile; try again")
        if slot == "setting":
            sounds["setting"] = new
        else:
            sounds["lines"][slot] = new
        books.update_one({"_id": book_id}, {"$set": {f"book.0.Book.Pages.{key}.sounds": sounds},
                                            "$addToSet": {"blockedSounds": old["id"]}})
    return sounds


@router.delete("/books/{book_id}/pages/{key}/sounds/{slot}")
def remove_sound(book_id: str = Path(pattern=BOOK_ID), key: str = Path(pattern=PAGE_KEY), slot: str = Path(pattern=SLOT)):
    """Remove a page's background or a line's effect, and block that sound for this book"""
    path = f"book.0.Book.Pages.{key}.sounds"
    with lock:
        sounds = _page(book_id, key).get("sounds") or {"setting": None, "lines": {}}
        gone = sounds["setting"] if slot == "setting" else sounds["lines"].pop(slot, None)
        if slot == "setting":
            sounds["setting"] = None
        if gone:
            books.update_one({"_id": book_id}, {"$set": {path: sounds}, "$addToSet": {"blockedSounds": gone["id"]}})
    return sounds


@router.get("/sounds/cues")
async def cues():
    """{"turn" | "end" | "ask": sound or null}, searched once and then cached."""
    return {k: await run_in_threadpool(source().find, q, "effect") for k, q in CUES.items()}


@router.get("/sounds/file/{sound_id}.mp3")
async def sound_file(sound_id: str = Path(pattern=r"^([0-9]{1,12}|el[0-9a-f]{12})$")):
    """A picked sound's MP3 (output/sfx/ is a cache, safe to delete)"""
    try:
        # by the id, not SOUND_SOURCE
        path = (elevenlabs.download(sound_id) if sound_id.startswith("el")
                else await run_in_threadpool(freesound.download, int(sound_id)))
    except Exception as e:
        raise HTTPException(502, f"couldn't fetch the sound: {e}") from e
    if not path:
        raise HTTPException(404, "no such sound")
    return FileResponse(path, media_type="audio/mpeg")
