"""Page mood: the decision model reads each page's text, with the whole story as context, and picks its overall
emotion; or Edit Book labels it. Stored as page["mood"]: {"choice", "p", "top"} from the model, {"choice", "by": "user"} from Edit Book."""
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
# Labels, criteria and instructions from scripts/compare_sentiment.py (sentiment-analysis-comparison worktree):
# Ekman's basic emotions + neutral (arXiv 2406.02251). Label the MOOD of the passage as a whole, not one character's
# feeling; neutral is the default (most sentences of most stories); disgust and the two surprises are rare.
MOODS = {
    "anger": "Anger: the passage is cross, hostile or indignant: a quarrel, a temper, someone storming off, "
             "sulking or in a huff, something unfair.",
    "disgust": "Disgust (rare): the passage is about something revolting or repulsive: filth, rot, a foul "
               "smell or taste, something nasty to touch. Not for mere dislike or annoyance.",
    "fear": "Fear: the passage feels threatening or frightening: danger, a scary dream, a menacing sound, "
            "someone lost, hiding or in peril.",
    "happiness": "Happiness: the passage is joyful, warm or contented: fun, play, love, friendship, pride, "
                 "relief, a happy ending.",
    "negative surprise": "Negative surprise (rare): the passage turns on a sudden, unexpected bad event: a "
                         "shock, an accident, an unwelcome discovery. Only when the suddenness is the point.",
    "neutral": "Neutral (the default): plain narration, setting the scene, ordinary actions or dialogue, "
               "titles, or any page without a clearly present emotion.",
    "positive surprise": "Positive surprise (rare): the passage turns on a sudden, unexpected good event: an "
                         "amazing discovery, a delightful twist. Only when the suddenness is the point.",
    "sadness": "Sadness: the passage is sorrowful or downhearted: loss, loneliness, missing someone, "
               "disappointment, giving up hope.",
}
INSTRUCTIONS = (
    "You get a whole children's picture book for context, then one page of it. Which emotion is the overall "
    "MOOD of that page: the feeling the passage as a whole gives a listener, not what one character feels "
    "about something? Choose neutral unless an emotion is clearly present in the page itself; most pages of "
    "most stories are neutral. Pick the other labels only when the page's own words carry that emotion.")
WORKERS = 4  # pages asked at once


def story_of(pages):
    """Every non-empty line of the book, in page order: the context each page is judged in"""
    return "\n".join(l["Dialogue"].strip() for p in pages.values() for l in p.get("text", []) if l["Dialogue"].strip())


def page_mood(text, story=""):
    """{"choice": top mood, "p": its probability, "top": [[mood, p], [mood, p]] (the top 2)} for a page's lines,
    read within `story` (story_of); None for a page without text. Raises on failure."""
    page = " ".join(l["Dialogue"].strip() for l in text if l["Dialogue"].strip())
    if not page:
        return None
    q = {"mood": {"type": "choice", "instructions": INSTRUCTIONS, "criteria": MOODS}}
    # ponytail: the whole story goes with every page; send only the neighbouring pages if a long book is too big
    a = decide(f"The whole story, for context:\n{story or page}\n\nThe page to label:\n{page}", q)["mood"]
    if a["choice"] not in MOODS:
        raise ValueError(f"unexpected choice {a['choice']!r}")
    top = sorted(((m, round(p, 3)) for m, p in a["probabilities"].items() if m in MOODS), key=lambda mp: -mp[1])[:2]
    return {"choice": top[0][0], "p": top[0][1], "top": [list(mp) for mp in top]}


def _try(text, story):
    try:
        return page_mood(text, story)
    except Exception as e:  # one page failing leaves it without a mood; calling again retries it
        print(f"mood: failed: {e!r}"[:300], flush=True)
        return "failed"


def set_moods(book_id, all=False, keys=None):
    """Ask the moods of pages without one (all: every page but those a user labeled; keys: only these pages)
    and store them. Returns {page key: mood or None}."""
    doc = books.find_one({"_id": book_id}, {"book": 1})
    if not doc:
        raise HTTPException(404, "no such book")
    pages = doc["book"][0]["Book"]["Pages"]
    story = story_of(pages)
    todo = {k: p["text"] for k, p in pages.items() if (keys is None or k in keys) and (not p.get("mood") or (all and p["mood"].get("by") != "user"))}
    with ThreadPoolExecutor(WORKERS) as pool:
        found = dict(zip(todo, pool.map(lambda t: _try(t, story), todo.values())))
    with lock:  # store only where the text is still what was asked about
        pages = (books.find_one({"_id": book_id}, {"book": 1}) or {"book": [{"Book": {"Pages": {}}}]})["book"][0]["Book"]["Pages"]
        done = {k: m for k, m in found.items() if m not in ("failed", None) and k in pages and pages[k]["text"] == todo[k]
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
    def decide(state, q):
        assert "Once there was a dog.\nThe old dog was gone." in state and state.endswith("The old dog was gone.")
        return {"mood": {"choice": "sadness", "probabilities": {"neutral": 0.1, "sadness": 0.71234, "fear": 0.19}}}
    story = story_of({"P1": {"text": [{"Dialogue": "Once there was a dog."}]},
                      "P2": {"text": [{"Dialogue": "The old dog was gone."}, {"Dialogue": " "}]}})
    assert page_mood([{"Character": "Narrator", "Dialogue": "The old dog was gone."}], story) == \
        {"choice": "sadness", "p": 0.712, "top": [["sadness", 0.712], ["fear", 0.19]]}
    assert page_mood([]) is None
    decide = lambda state, q: {"mood": {"choice": "Happy", "probabilities": {"Happy": 1}}}
    assert _try([{"Character": "Narrator", "Dialogue": "Hi."}], "Hi.") == "failed"
    print("ok")
