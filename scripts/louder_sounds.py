"""Regenerate the ElevenLabs sounds in use that came out too quiet (below elevenlabs.QUIET_DB), and point the pages
at the new ones. Lists them and the credit cost by default; --apply generates each once, and a page only gets the
new one if it's louder. Old files stay in output/sfx/ (a cache). Needs ffmpeg.
Run: python -m scripts.louder_sounds [--below DB] [--apply]"""
import argparse
import os

from backend.clients import elevenlabs
from backend.db import books, lock

CREDITS = {"loop": 40 * elevenlabs.LOOP_SECONDS, "effect": 40 * elevenlabs.EFFECT_SECONDS}  # per generation (ElevenLabs pricing)


def quiet_sounds(below=elevenlabs.QUIET_DB):
    """{old id: (kind, sound, dB, [(book id, page key, slot)])} for the sounds pages use that are quieter than `below`"""
    found = {}
    for doc in books.find({}, {"book": 1}):
        for key, page in doc["book"][0]["Book"]["Pages"].items():
            had = page.get("sounds") or {}
            slots = [("setting", had.get("setting"))] + list((had.get("lines") or {}).items())
            for slot, s in slots:
                path = s and elevenlabs.download(s["id"])
                if not path:
                    continue
                if s["id"] not in found:
                    with open(path, "rb") as f:
                        db = elevenlabs.level_db(f.read())
                    if db is None or db >= below:
                        found[s["id"]] = None
                        continue
                    found[s["id"]] = ("loop" if slot == "setting" else "effect", s, db, [])
                if found[s["id"]]:
                    found[s["id"]][3].append((doc["_id"], key, slot))
    return {k: v for k, v in found.items() if v}


def replace(book_id, key, slot, old_id, new):
    """Point one page slot at the new sound, if it still uses the old one"""
    path = f"book.0.Book.Pages.{key}.sounds"
    with lock:
        doc = books.find_one({"_id": book_id}, {"book": 1})
        sounds = (doc["book"][0]["Book"]["Pages"].get(key) or {}).get("sounds") if doc else None
        if not sounds:
            return False
        if slot == "setting" and (sounds.get("setting") or {}).get("id") == old_id:
            sounds["setting"] = new
        elif slot != "setting" and (sounds.get("lines") or {}).get(slot, {}).get("id") == old_id:
            sounds["lines"][slot] = {**new, "word": sounds["lines"][slot]["word"]}
        else:
            return False  # changed meanwhile (Pick again, removed)
        books.update_one({"_id": book_id}, {"$set": {path: sounds}})
    return True


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--apply", action="store_true", help="generate and update the pages (spends ElevenLabs credits)")
    p.add_argument("--below", type=float, default=elevenlabs.QUIET_DB, help="only sounds quieter than this (dB)")
    args = p.parse_args()
    if not elevenlabs._ffmpeg:
        raise SystemExit("needs ffmpeg to measure the sounds")
    todo = quiet_sounds(args.below)
    cost = sum(CREDITS[kind] for kind, *_ in todo.values())
    print(f"{len(todo)} quiet sounds (below {args.below} dB), "
          f"{cost:,} credits to regenerate them once")
    for old_id, (kind, s, db, uses) in sorted(todo.items(), key=lambda kv: kv[1][2]):
        print(f"  {db:6.1f} dB  {kind:6}  {old_id}  {len(uses)} use(s)  {s['keyword'][:70]}")
    if not args.apply:
        print("Nothing changed. Run with --apply to regenerate them.")
        return
    for old_id, (kind, s, db, uses) in todo.items():
        take = 1
        while os.path.isfile(elevenlabs._path(elevenlabs.sound_id(s["keyword"], kind, take))):
            take += 1  # a take made before (Pick again): make a new one
        new = elevenlabs.generate(s["keyword"], kind, take)
        new_db = new and elevenlabs.level_db(open(elevenlabs.download(new["id"]), "rb").read())
        if not new or new_db is None or new_db <= db:
            print(f"  kept {old_id}: {'generation failed' if not new else f'new one no louder ({new_db} dB)'}")
            continue
        done = sum(replace(b, k, slot, old_id, new) for b, k, slot in uses)
        print(f"  {old_id} {db:.0f} dB -> {new['id']} {new_db:.0f} dB, {done} page slot(s) updated")


if __name__ == "__main__":
    main()
