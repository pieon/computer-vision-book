"""Each reader sees only their own books, stats and Last Read Book. Run: python -m backend.routes.test_readers (needs MongoDB only)."""
from datetime import datetime, timezone

from fastapi import HTTPException

from backend.db import books, readers, reading
from backend.routes.books import Reading, list_books, save_reading
from backend.routes.readers import reader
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
    print("ok")
finally:
    cleanup()
