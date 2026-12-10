"""Reader profiles ("Who's reading?"): a name or participant code per reader, no passwords.
The app sends the chosen one as the X-Reader header (URL-encoded, so any script works)."""
from datetime import datetime, timezone
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from backend.db import readers

router = APIRouter()


def clean(name):
    """The name trimmed; 400 unless 1-30 characters."""
    name = (name or "").strip()
    if not 1 <= len(name) <= 30:
        raise HTTPException(400, "a reader name is 1-30 characters")
    return name


def reader(x_reader: str = Header()):
    """Dependency: the reader the request is for."""
    return clean(unquote(x_reader))


class NewReader(BaseModel):
    name: str


@router.get("/readers")
def list_readers():
    """Every reader's name, A-Z."""
    return sorted(r["_id"] for r in readers.find({}, {"_id": 1}))


@router.post("/readers", status_code=204)
def add_reader(r: NewReader):
    """Add a reader; an existing name is kept as is."""
    readers.update_one({"_id": clean(r.name)}, {"$setOnInsert": {"createdAt": datetime.now(timezone.utc)}}, upsert=True)
