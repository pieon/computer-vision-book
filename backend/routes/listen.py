"""Live transcription: the reader's mic audio in over a websocket, Deepgram's transcripts back out."""
import re
from datetime import datetime, timezone

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from backend import reading_log
from backend.db import BOOK_ID, books, reading
from backend.keyterms import book_keyterms
from backend.clients import deepgram

router = APIRouter()


@router.websocket("/listen")
async def listen(ws: WebSocket):
    """Binary messages from the browser = audio chunks; text messages back = {"transcript", "final"}."""
    await ws.accept()
    start = datetime.now(timezone.utc)

    async def chunks():
        while True:
            yield await ws.receive_bytes()

    reading_id = ws.query_params.get("reading", "")
    book_id = ws.query_params.get("book", "")
    doc = books.find_one({"_id": book_id}, {"book": 1}) if re.match(BOOK_ID, book_id) else None
    terms = book_keyterms(doc) if doc else []
    reading_log.log(reading_id, "keyterms", ", ".join(terms))

    def on_text(text, final):
        kind = "utterance end" if final == "end" else "final" if final else "interim"
        reading_log.log(reading_id, f"deepgram {kind}", text)
        return ws.send_json({"transcript": text, "final": final})

    try:
        await deepgram.transcribe(chunks(), on_text, terms)
    except WebSocketDisconnect:  # the reader left the book: the normal way this ends
        pass
    except Exception as e:  # e.g. missing key or Deepgram refused; show it, close the socket
        print(f"listen failed: {e!r}")
        await ws.close(code=1011)
    finally: # one socket = one reading session
        # ponytail: no mic = reading not counted
        minutes = (datetime.now(timezone.utc) - start).total_seconds() / 60
        reading.insert_one({"bookId": book_id, "reader": ws.query_params.get("reader", "").strip(),
                            "start": start, "minutes": minutes})
