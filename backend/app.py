"""Book scanner backend. Run from the repo root: python -m backend"""
import os

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from backend.config import IMG_DIR, ROOT
from backend.routes import books, listen, mood, question_acknowledgment, readers, scan, sounds, stats, tts, turn

app = FastAPI()
for feature in (scan, turn, books, sounds, mood, stats, listen, tts, question_acknowledgment, readers):
    app.include_router(feature.router)

os.makedirs(IMG_DIR, exist_ok=True)
# page images, e.g. /images/<id>/page_001.png
# ponytail: full-size PNG covers; serve thumbnails if the library gets slow
app.mount("/images", StaticFiles(directory=IMG_DIR), name="images")
# mood music, e.g. /bgm/V1/V1Anger.mp3 (output/bgm/<version>/, added by hand)
app.mount("/bgm", StaticFiles(directory=os.path.join(ROOT, "output", "bgm"), check_dir=False), name="bgm")
