"""Regenerate the ElevenLabs sounds pages use with the current model (elevenlabs.MODEL_SFX), and point the pages at
the new ones. Lists them and the credit cost by default; --apply generates them. Old files stay in output/sfx/.
Run: python -m scripts.regenerate_sounds [--apply]"""
import argparse
from concurrent.futures import ThreadPoolExecutor

from backend.clients import elevenlabs
from backend.db import books
from scripts.louder_sounds import CREDITS, replace


def stale_sounds():
    """{(kind, prompt): [(book id, page key, slot, old id)]} for the generated sounds not made with the current model"""
    found = {}
    for doc in books.find({}, {"book": 1}):
        for key, page in doc["book"][0]["Book"]["Pages"].items():
            had = page.get("sounds") or {}
            for slot, s in [("setting", had.get("setting"))] + list((had.get("lines") or {}).items()):
                if not s or not elevenlabs.ID.match(s["id"]):
                    continue  # none, or Freesound
                kind = "loop" if slot == "setting" else "effect"
                if s["id"] != elevenlabs.sound_id(s["keyword"], kind):
                    found.setdefault((kind, s["keyword"]), []).append((doc["_id"], key, slot, s["id"]))
    return found


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--apply", action="store_true", help="generate and update the pages (spends ElevenLabs credits)")
    args = p.parse_args()
    todo = stale_sounds()
    loops = sum(kind == "loop" for kind, _ in todo)
    print(f"{len(todo)} sounds to make with {elevenlabs.MODEL_SFX} ({loops} loops, {len(todo) - loops} effects), "
          f"{sum(CREDITS[kind] for kind, _ in todo):,} credits")
    if not args.apply:
        print("Nothing changed. Run with --apply to regenerate them.")
        return

    def one(item):
        (kind, prompt), uses = item
        new = elevenlabs.generate(prompt, kind)
        done = new and sum(replace(b, k, slot, old, new) for b, k, slot, old in uses)
        print(f"  {'ok  ' if new else 'FAIL'} {kind:6} {done or 0}/{len(uses)} page(s)  {prompt[:60]}", flush=True)
        return bool(new)

    with ThreadPoolExecutor(elevenlabs.CONCURRENT) as pool:
        ok = sum(pool.map(one, todo.items()))
    print(f"{ok}/{len(todo)} regenerated; run again to retry the failed ones")


if __name__ == "__main__":
    main()
