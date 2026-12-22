"""Each reader sees only their own books, stats and Last Read Book. Run: python -m backend.routes.test_readers (needs MongoDB only)."""
from datetime import datetime, timezone

from fastapi import HTTPException

from backend.db import books, readers, reading
from backend.routes.books import Reading, list_books, save_reading
from backend.routes.readers import Avatar, NewReader, add_reader, list_readers, reader, remove_reader, set_avatar, sign_in
from backend.routes.stats import stats

A, B = "zz-reader-a", "zz-reader-b"
BOOK_A, BOOK_B = "zz-rd-book-a", "zz-rd-book-b"


def book(owner):
    page = {"img": "p.png", "text": [{"Character": "Narrator", "Dialogue": "Hi."}]}
    return {"owner": owner, "texts": ["Hi."], "createdAt": datetime.now(timezone.utc),
            "book": [{"Book": {"Name": owner, "Pages": {"Cover": page}, "Characters": []}}]}


def cleanup():
    books.delete_many({"_id": {"$in": [BOOK_A, BOOK_B]}})
    readers.delete_many({"_id": {"$in": [A, B, "P01 한글"]}})
    reading.delete_many({"reader": {"$in": [A, B]}})


cleanup()
try:
    books.insert_one({"_id": BOOK_A, **book(A)})
    books.insert_one({"_id": BOOK_B, **book(B)})
    reading.insert_one({"bookId": BOOK_A, "reader": A, "start": datetime.now(timezone.utc), "minutes": 5})

    assert [r["id"] for r in list_books(A)] == [BOOK_A]  # B's book isn't in A's library
    assert [r["id"] for r in list_books(B)] == [BOOK_B]

    save_reading(Reading(page=0, finished=False, cast={}), BOOK_A, A)
    assert stats(A)["latest"]["id"] == BOOK_A and len(stats(A)["reading"]) == 1
    assert stats(B) == {"reading": [], "latest": None}  # A's reading isn't B's

    books.delete_one({"_id": BOOK_A})
    assert stats(A)["latest"] is None  # last read book deleted

    assert reader("P01%20%ED%95%9C%EA%B8%80") == "P01 한글"  # URL-encoded header -> any script
    for bad in ["", "%20%20", "x" * 31]:
        try:
            reader(bad)
            raise AssertionError(f"accepted {bad!r}")
        except HTTPException as e:
            assert e.status_code == 400
    add_reader(NewReader(name=A))
    set_avatar(Avatar(avatar=5), A)
    add_reader(NewReader(name=A))  # re-adding keeps the avatar
    assert readers.find_one({"_id": A})["avatar"] == 5
    add_reader(NewReader(name=B))
    mine = [r for r in list_readers() if r["name"] in (A, B)]
    assert mine == [{"name": A, "avatar": 5}, {"name": B, "avatar": None}]
    assert sign_in(A.upper()) == {"name": A, "avatar": 5}  # any letter case
    remove_reader(B)
    try:
        sign_in(B)
        raise AssertionError("signed in as a removed reader")
    except HTTPException as e:
        assert e.status_code == 404
    assert B not in [r["name"] for r in list_readers()]
    assert [r["id"] for r in list_books(B)] == [BOOK_B]  # removing keeps the books
    try:
        set_avatar(Avatar(avatar=1), B)  # only the admin page adds readers
        raise AssertionError("set an avatar for a removed reader")
    except HTTPException as e:
        assert e.status_code == 404
    assert readers.find_one({"_id": B}) is None
    for bad in [-1, 24]:
        try:
            Avatar(avatar=bad)
            raise AssertionError(f"accepted avatar {bad}")
        except ValueError:
            pass
    print("ok")
finally:
    cleanup()
