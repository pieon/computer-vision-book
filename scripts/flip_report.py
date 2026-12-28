"""Why page-turn detection missed: each motion-peak sheet in a turn_sheets folder, and what the decision model said.
A judged sheet is a byte-identical copy of its peak sheet (named with the answer), so they pair by content hash.
Run: python -m scripts.flip_report output/turn_sheets/<folder> [more folders...]
     python -m scripts.flip_report          (self-check)"""
import hashlib
import os
import re
import sys
import tempfile
from collections import Counter

ANSWERS = ("page_turn", "no_turn", "unclear", "error")
BANDS = ((0, 10, "7-9"), (10, 17, "10-16"), (17, 101, "17+"))  # motion % ranges for the summary


def answer_of(name):
    """'page_turn_p0.9' / 'no_turn_p0.93' / 'error' from a judged sheet's file name"""
    m = re.search(r"_(page_turn|no_turn|unclear|error)(_p[\d.]+?)?\.jpg$", name)
    return (m.group(1) + (m.group(2) or "")) if m else None


def report(folder):
    """[(time, page, motion, answer or 'NOT SENT')] for the folder's peak sheets, in time order"""
    files = sorted(f for f in os.listdir(folder) if f.endswith(".jpg"))
    digest = {f: hashlib.md5(open(os.path.join(folder, f), "rb").read()).hexdigest() for f in files}
    judged = {digest[f]: answer_of(f) for f in files if answer_of(f)}
    rows = []
    for f in files:
        m = re.match(r"([\d-]+)_p(\d+)_\w*?motion(\d+)\.jpg$", f)
        if m:
            rows.append((m.group(1), int(m.group(2)), int(m.group(3)), judged.get(digest[f], "NOT SENT")))
    return rows


def print_report(folder):
    rows = report(folder)
    print(f"== {folder}")
    for t, page, motion, ans in rows:
        print(f"  {t}  p{page:<3} motion {motion:>3}  {ans}")
    kinds = Counter(a.split("_p")[0] if a != "NOT SENT" else a for *_, a in rows)
    print(f"  {len(rows)} sheets, {len(rows) - kinds['NOT SENT']} sent: " + ", ".join(f"{k} {kinds[k]}" for k in ANSWERS + ("NOT SENT",)))
    for lo, hi, name in BANDS:
        band = Counter(a.split("_p")[0] if a != "NOT SENT" else a for _, _, m, a in rows if lo <= m < hi)
        print(f"  motion {name:>5}: " + ", ".join(f"{k} {band[k]}" for k in ANSWERS + ("NOT SENT",) if band[k]))


def self_check():
    with tempfile.TemporaryDirectory() as d:
        for name, data in [("12-00-00-000_p2_peak_motion7.jpg", b"a"), ("12-00-01-000_p2_no_turn_p0.95.jpg", b"a"),
                           ("12-00-02-000_p2_peak_motion22.jpg", b"b")]:
            with open(os.path.join(d, name), "wb") as f:
                f.write(data)
        assert report(d) == [("12-00-00-000", 2, 7, "no_turn_p0.95"), ("12-00-02-000", 2, 22, "NOT SENT")], report(d)
    print("ok")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        for folder in sys.argv[1:]:
            print_report(folder)
    else:
        self_check()
