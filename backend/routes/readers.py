"""Reader profiles ("Who's reading?"): a name or participant code per reader, no passwords.
The app sends the chosen one as the X-Reader header (URL-encoded, so any script works)."""
from datetime import datetime, timezone
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field
from pymongo.collation import Collation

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


class Avatar(BaseModel):
    avatar: int = Field(ge=0, le=23)  # parent avatar: frontend/public/avatars/adult<n>.png


@router.get("/readers")
def list_readers():
    """Every reader, A-Z (the admin page): [{name, avatar}], avatar None until picked."""
    return [{"name": r["_id"], "avatar": r.get("avatar")} for r in readers.find({}, {"avatar": 1}).sort("_id", 1)]


@router.get("/readers/{name:path}")
def sign_in(name: str):
    """A participant's sign-in with their code, any letter case: {name (as added), avatar}; 404 if not added."""
    r = readers.find_one({"_id": clean(name)}, {"avatar": 1}, collation=Collation("en", strength=2))
    if not r:
        raise HTTPException(404, "no such reader")
    return {"name": r["_id"], "avatar": r.get("avatar")}


@router.post("/readers", status_code=204)
def add_reader(r: NewReader):
    """Add a reader (the admin page); an existing name is kept as is."""
    readers.update_one({"_id": clean(r.name)}, {"$setOnInsert": {"createdAt": datetime.now(timezone.utc)}}, upsert=True)


@router.put("/readers/{name:path}", status_code=204)
def set_avatar(a: Avatar, name: str):
    """Set a reader's parent avatar (picked at their first sign-in); 404 for a reader not added on the admin page."""
    if not readers.update_one({"_id": clean(name)}, {"$set": {"avatar": a.avatar}}).matched_count:
        raise HTTPException(404, "no such reader")


@router.delete("/readers/{name:path}", status_code=204)
def remove_reader(name: str):
    """Remove a reader profile (the admin page). Their books and reading time stay, under their name:
    adding the same name again brings them back."""
    readers.delete_one({"_id": clean(name)})
