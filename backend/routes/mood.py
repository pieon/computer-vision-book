"""Page mood, from the book's summary: once a book is scanned, GPT summarizes it in 5 sentences, each over a run of
pages; the decision model picks each sentence's mood (the summary as context), and it goes to that sentence's pages as
{"choice", "p", "top", "by": "summary", "sentence": i}; the summary to doc["summary"]. Edit Book can label a page
instead: {"choice", "by": "user"}. Pages aren't labeled one by one, and a page keeps its mood when its lines are edited.
The first summary also gives the book its music set (doc["music"], e.g. "V2"): the sets in turn, book after book."""
import json
import os
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel
from fastapi.concurrency import run_in_threadpool

from backend.clients import bedrock_gpt
from backend.clients.arc import decide
from backend.config import BGM_DIR
from backend.pipeline.book.book_builder import page_key
from backend.db import BOOK_ID, books, lock
from backend.routes.sounds import PAGE_KEY

router = APIRouter()
# Labels, criteria and instructions from scripts/compare_sentiment.py (sentiment-analysis-comparison worktree):
# Ekman's basic emotions + neutral (arXiv 2406.02251). Label the MOOD of the passage as a whole, not one character's
# feeling; neutral is the default (most sentences of most stories); surprise is rare. Disgust is left out, and
# surprise is one label for good and bad surprises.
MOODS = {
    "anger": "Anger: the passage is cross, hostile or indignant: a quarrel, a temper, someone storming off, "
             "sulking or in a huff, something unfair.",
    "fear": "Fear: the passage feels threatening or frightening: danger, a scary dream, a menacing sound, "
            "someone lost, hiding or in peril.",
    "happiness": "Happiness: the passage is joyful, warm or contented: fun, play, love, friendship, pride, "
                 "relief, a happy ending.",
    "neutral": "Neutral: plain narration, setting the scene, ordinary actions or dialogue, "
               "titles, or any page without a clearly present emotion.",
    "surprise": "Surprise: the passage turns on something sudden and unexpected, good or bad: an amazing discovery, "
                "a delightful twist, a sudden shock, an accident, something appearing out of nowhere. Only when the "
                "suddenness is the point.",
    "sadness": "Sadness: the passage is sorrowful or downhearted: loss, loneliness, missing someone, "
               "disappointment, giving up hope.",
}
# The decision model's prompt. With "most pages are neutral" it took that as a rule: on 30 summary sentences it picked
# neutral 20 times to GPT's 6, its 2nd choice usually GPT's (output/summary_mood_v2_20261216-160103.log).
# So no neutral default, characters' feelings count, and neutral is narrowed (DM_MOODS; MOODS stays for Edit Book).
INSTRUCTIONS = (
    "You get a children's picture book's story as numbered sentences, then one sentence of it to label. Which emotion "
    "is the overall MOOD of that sentence: the feeling it gives a listener, including how the characters in it feel? "
    "Read it where it sits in the story: what came before can give it its feeling.")
DM_MOODS = {**MOODS, "neutral": "Neutral: only when the passage carries no feeling at all: a title, pure "
                                "scene-setting, a list of plain actions. If any emotion is present, even mild, pick it."}
WORKERS = 4  # sentences asked at once
SENTENCES = 5
SUMMARY = (
    f"You get a children's picture book, page by page. Summarize its story in {SENTENCES} sentences, in story order "
    f"(fewer only if the book has fewer than {SENTENCES} pages). Each sentence covers a run of consecutive pages: "
    "give the page number where its run starts. The first starts at page 1; each later one starts after the one "
    'before it. Reply with JSON only: {"sentences": [{"text": "<sentence>", "start": <page number>}, ...]}')


def mood_of(sentence, story, at):
    """{"choice", "p", "top": [[mood, p], [mood, p]] (the top 2)} for sentence number `at` of `story` (the numbered
    summary). Raises on failure."""
    q = {"mood": {"type": "choice", "instructions": INSTRUCTIONS, "criteria": DM_MOODS}}
    a = decide(f"The whole story, for context:\n{story}\n\nLabel sentence {at} of the story above:\n{sentence}", q)["mood"]
    if a["choice"] not in MOODS:
        raise ValueError(f"unexpected choice {a['choice']!r}")
    top = sorted(((m, round(p, 3)) for m, p in a["probabilities"].items() if m in MOODS), key=lambda mp: -mp[1])[:2]
    return {"choice": top[0][0], "p": top[0][1], "top": [list(mp) for mp in top]}


def sentence_moods(sentences):
    """The decision model's mood for each summary sentence, read within the whole summary: [mood or None (failed)]"""
    story = "\n".join(f"{i}. {t}" for i, t in enumerate(sentences, 1))

    def one(i):
        try:
            return mood_of(sentences[i - 1], story, i)
        except Exception as e:  # that sentence's pages stay without a mood; summarizing again retries it
            print(f"mood: sentence {i} failed: {e!r}"[:300], flush=True)
            return None
    with ThreadPoolExecutor(WORKERS) as pool:
        return list(pool.map(one, range(1, len(sentences) + 1)))


def summarize(texts):
    """GPT's summary of the book's page texts (texts[i] is page_key(i); None for a page without one):
    [{"text": sentence, "pages": [page keys]}], every page under exactly one sentence. Raises on a bad reply."""
    pages = "\n\n".join(f"Page {i + 1}:\n{t.strip()}" for i, t in enumerate(texts) if t and t.strip())
    if not pages:
        return []
    reply = json.loads(bedrock_gpt.chat([{"role": "system", "content": SUMMARY}, {"role": "user", "content": pages}],
                                        seed=0, max_tokens=2048))
    sentences = reply["sentences"]
    starts = [int(s["start"]) for s in sentences]
    if not sentences or len(sentences) > SENTENCES or starts[0] != 1 or starts != sorted(set(starts)) or starts[-1] > len(texts):
        raise ValueError(f"bad summary starts {starts} for {len(texts)} pages")
    ends = starts[1:] + [len(texts) + 1]
    return [{"text": s["text"].strip(), "pages": [page_key(i - 1) for i in range(a, b)]}
            for s, a, b in zip(sentences, starts, ends)]


def next_music():
    """The music set for a newly scanned book: the sets in output/bgm (V1, V2, ...) in turn, by how many books have one;
    None if there are none."""
    sets = sorted(d for d in os.listdir(BGM_DIR) if os.path.isdir(os.path.join(BGM_DIR, d))) if os.path.isdir(BGM_DIR) else []
    return sets[books.count_documents({"music": {"$exists": True}}) % len(sets)] if sets else None


def summarize_book(book_id, keep=False):
    """Summarize the book (GPT), have the decision model pick each sentence's mood, and give it to that sentence's pages
    (but user labels).
    keep: reuse the stored summary's sentences, only pick the moods again. Returns the summary: [{"text", "pages", "mood"}]."""
    doc = books.find_one({"_id": book_id}, {"texts": 1, "summary": 1})
    if not doc:
        raise HTTPException(404, "no such book")
    texts = doc.get("texts", [])
    summary = ([{"text": s["text"], "pages": s["pages"]} for s in doc["summary"]] if keep and doc.get("summary")
               else summarize(texts))
    for s, mood in zip(summary, sentence_moods([s["text"] for s in summary])):
        s["mood"] = mood
    with lock:  # store only if the pages are still the ones summarized
        doc = books.find_one({"_id": book_id}, {"texts": 1, "book": 1, "music": 1})
        if not doc or doc.get("texts", []) != texts:
            raise HTTPException(409, "the book changed while it was summarized")
        pages = doc["book"][0]["Book"]["Pages"]
        moods = {f"book.0.Book.Pages.{k}.mood": {**s["mood"], "by": "summary", "sentence": i}
                 for i, s in enumerate(summary) if s["mood"] for k in s["pages"]
                 if k in pages and (pages[k].get("mood") or {}).get("by") != "user"}
        if "music" not in doc and (music := next_music()):  # once, when the scan is done; outside "book", which
            moods["music"] = music                          # page edits rebuild
        books.update_one({"_id": book_id}, {"$set": {"summary": summary, **moods}})
    print(f"summary: {book_id}\n" + "\n".join(
        f"  {i + 1}. {s['text']}\n     pages: {', '.join(s['pages'])}\n     mood: "
        + (" · ".join(f"{m} {round(p * 100)}%" for m, p in s["mood"]["top"]) if s["mood"] else "failed")
        for i, s in enumerate(summary)), flush=True)
    return summary


@router.post("/books/{book_id}/summary")
async def summarize_moods(book_id: str = Path(pattern=BOOK_ID)):
    """After a scan: summarize the book in 5 sentences and set each page's mood from its sentence's. Replies the summary.
    Also redoes the moods on request (e.g. after edits)."""
    return await run_in_threadpool(summarize_book, book_id)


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
        assert state.startswith("The whole story, for context:\n1. The dog played.\n2. The old dog was gone.\n"), state
        at = 2 if state.endswith("Label sentence 2 of the story above:\nThe old dog was gone.") else 1
        assert at == 2 or state.endswith("Label sentence 1 of the story above:\nThe dog played."), state
        assert "only when the passage carries no feeling" in q["mood"]["criteria"]["neutral"]
        if at == 1:
            return {"mood": {"choice": "Happy", "probabilities": {"Happy": 1}}}  # not a mood: that sentence fails
        return {"mood": {"choice": "sadness", "probabilities": {"neutral": 0.1, "sadness": 0.71234, "fear": 0.19}}}
    assert sentence_moods(["The dog played.", "The old dog was gone."]) == \
        [None, {"choice": "sadness", "p": 0.712, "top": [["sadness", 0.712], ["fear", 0.19]]}]
    assert sentence_moods([]) == []

    def gpt(starts):
        bedrock_gpt.chat = lambda m, seed=None, max_tokens=512: json.dumps(
            {"sentences": [{"text": f" S{i} ", "start": s} for i, s in enumerate(starts)]})
    texts = ["t0", "t1", None, "t3", "t4"]
    gpt([1, 3, 4])
    assert summarize(texts) == [{"text": "S0", "pages": ["Cover", "PageOne"]}, {"text": "S1", "pages": ["PageTwo"]},
                                {"text": "S2", "pages": ["PageThree", "PageFour"]}]
    for bad in ([2, 3], [1, 3, 3], [1, 4, 3], [1, 6], [], [1, 2, 3, 4, 5, 5]):
        gpt(bad)
        try:
            summarize(texts)
            raise AssertionError(f"accepted {bad}")
        except ValueError:
            pass
    assert summarize([None, " "]) == []
    print("ok")
