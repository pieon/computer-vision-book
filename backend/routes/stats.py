"""Home page numbers, per reader."""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends

from backend.db import books, readers, reading
from backend.routes.readers import reader

router = APIRouter()


@router.get("/stats")
def stats(who: str = Depends(reader)):
    """This reader's Home data: their last 8 days of readings (UTC), and their last book read (None if none or deleted)"""
    since = datetime.now(timezone.utc) - timedelta(days=8)
    sessions = list(reading.find({"reader": who, "start": {"$gte": since}}, {"_id": 0, "start": 1, "minutes": 1}))

    latest = None
    last = (readers.find_one({"_id": who}) or {}).get("lastRead")
    doc = last and books.find_one({"_id": last["book"]}, {"book": 1})
    if doc:
        book = doc["book"][0]["Book"]
        latest = {"id": doc["_id"], "name": book["Name"], "pages": len(book["Pages"]),
                  "read": {k: last[k] for k in ("page", "finished", "cast")}}
    utc = lambda t: t.replace(tzinfo=timezone.utc).isoformat()
    return {"reading": [{"start": utc(r["start"]), "minutes": r["minutes"]} for r in sessions],
            "latest": latest}
