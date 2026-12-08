"""Page mood: the decision model reads each page's text and picks its overall sentiment, or Edit Book labels it.
Stored as page["mood"]: {"choice", "p"} from the model, {"choice", "by": "user"} from Edit Book."""
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel
from fastapi.concurrency import run_in_threadpool

from backend.clients.arc import decide
from backend.db import BOOK_ID, books, lock
from backend.routes.sounds import PAGE_KEY

router = APIRouter()
MOODS = {
    "Calming": "peaceful, settled, everyday scene; no threat",
    "Mysterious": "something unexplained; curiosity; quiet intrigue",
    "Suspenseful": "danger approaching; tension building, not yet released",
    "Dark": "threat, cruelty, or loss is present and serious",
    "Intense": "peak confrontation; fast, high-stakes action",
    "Somber": "grief, regret, or quiet sadness",
    "Uplifting": "hope, triumph, or warm reunion",
}
WORKERS = 4  # pages asked at once


def page_mood(text):
    """{"choice": top mood, "p": its probability, "top": [[mood, p], [mood, p]] (the top 2)} for a page's lines;
    None for a page without text. Raises on failure."""
    lines = "\n".join(f"{l['Character']}: {l['Dialogue']}" for l in text)
    if not lines:
        return None
    q = {"mood": {
        "type": "choice",
        "instructions": "Here is the text of one page of a children's picture book, one line per row as "
                        "'speaker: words'. What is the overall mood of this page?\n\n" + lines,
        "criteria": MOODS,
    }}
    a = decide("Mood of one page of a children's picture book.", q)["mood"]
    if a["choice"] not in MOODS:
        raise ValueError(f"unexpected choice {a['choice']!r}")
    top = sorted(((m, round(p, 3)) for m, p in a["probabilities"].items() if m in MOODS), key=lambda mp: -mp[1])[:2]
    return {"choice": top[0][0], "p": top[0][1], "top": [list(mp) for mp in top]}


def _try(text):
    try:
        return page_mood(text)
    except Exception as e:  # one page failing leaves it without a mood; calling again retries it
        print(f"mood: failed: {e!r}"[:300], flush=True)
        return "failed"


def set_moods(book_id, all=False, keys=None):
    """Ask the moods of pages without one (all: every page but those a user labeled; keys: only these pages)
    and store them. Returns {page key: mood or None}."""
    doc = books.find_one({"_id": book_id}, {"book": 1})
    if not doc:
        raise HTTPException(404, "no such book")
    todo = {k: p["text"] for k, p in doc["book"][0]["Book"]["Pages"].items() if (keys is None or k in keys) and ("mood" not in p or (all and p["mood"].get("by") != "user"))}
    with ThreadPoolExecutor(WORKERS) as pool:
        found = dict(zip(todo, pool.map(_try, todo.values())))
    with lock:  # store only where the text is still what was asked about
        pages = (books.find_one({"_id": book_id}, {"book": 1}) or {"book": [{"Book": {"Pages": {}}}]})["book"][0]["Book"]["Pages"]
        done = {k: m for k, m in found.items() if m != "failed" and k in pages and pages[k]["text"] == todo[k]
                and (pages[k].get("mood") or {}).get("by") != "user"}  # labeled meanwhile: the label stays
        if done:
            books.update_one({"_id": book_id}, {"$set": {f"book.0.Book.Pages.{k}.mood": m for k, m in done.items()}})
    return {k: found[k] if found[k] != "failed" else None for k in found}


def mood_later(book_id, key):
    """A scanned or edited page's mood, in the background; a failure leaves it without one (POST .../moods retries)."""
    def run():
        try:
            set_moods(book_id, keys={key})
        except Exception as e:  # e.g. the book was deleted meanwhile
            print(f"mood: {book_id} {key} failed: {e!r}"[:300], flush=True)
    threading.Thread(target=run, daemon=True).start()


@router.post("/books/{book_id}/moods")
async def pick_moods(book_id: str = Path(pattern=BOOK_ID), all: bool = False):
    """Decide each page's mood from its text (all=true: redo every page). Replies {page key: {choice, p} or null}."""
    return await run_in_threadpool(set_moods, book_id, all)


@router.get("/moods")
def moods():
    """The moods to choose from: {name: description}"""
    return MOODS


class MoodLabel(BaseModel):
    mood: Optional[str]  # one of MOODS, or None to clear


@router.put("/books/{book_id}/pages/{key}/mood")
def label_mood(label: MoodLabel, book_id: str = Path(pattern=BOOK_ID), key: str = Path(pattern=PAGE_KEY)):
    """Edit Book: label a page's mood (null clears it). Replies with the stored mood."""
    if label.mood is not None and label.mood not in MOODS:
        raise HTTPException(422, "no such mood")
    mood = label.mood and {"choice": label.mood, "by": "user"}
    path = f"book.0.Book.Pages.{key}"
    with lock:
        hit = books.update_one({"_id": book_id, path: {"$exists": True}},
                               {"$set": {f"{path}.mood": mood}} if mood else {"$unset": {f"{path}.mood": ""}})
    if not hit.matched_count:
        raise HTTPException(404, "no such page")
    return mood


if __name__ == "__main__":  # check without the API: python -m backend.routes.mood
    decide = lambda state, q: {"mood": {"choice": "Somber", "probabilities": {"Calming": 0.1, "Somber": 0.71234, "Dark": 0.19}}}
    assert page_mood([{"Character": "Narrator", "Dialogue": "The old dog was gone."}]) == \
        {"choice": "Somber", "p": 0.712, "top": [["Somber", 0.712], ["Dark", 0.19]]}
    assert page_mood([]) is None
    decide = lambda state, q: {"mood": {"choice": "Happy", "probabilities": {"Happy": 1}}}
    assert _try([{"Character": "Narrator", "Dialogue": "Hi."}]) == "failed"
    print("ok")
