"""Deepgram keyterms for a book: cast names, rare words, and proper nouns, picked from its own text."""
import re

from wordfreq import zipf_frequency

RARE = 3.0  # Zipf frequency below this = rare enough to boost (made-up words score 0, "the" 7.7)
CAP = 50  # Deepgram wants a short, focused list
NOT_NAMES = {"Narrator", "Onomatopoeia", "Unknown"}
COMMON = 5.0  # a capitalized word this common ("Next", "The") is just a sentence start we missed, e.g. after a quote


def keyterms(lines, names):
    """Names first, then rare words and mid-sentence capitalized words, rarest first."""
    picked = {}  # lowercase -> (zipf, as written)
    for line in lines:
        start = True  # next word starts a sentence
        for tok in re.findall(r"[A-Za-z][A-Za-z'’-]*|[.!?]", re.sub(r"<[^>]+>", " ", line)):
            if tok in ".!?":
                start = True
                continue
            word = re.sub(r"['’]s$", "", tok).strip("'’-")
            zipf = zipf_frequency(word, "en")
            name = word[0].isupper() and not word.isupper() and not start and zipf < COMMON  # not "I", "POCKET"
            if word and (zipf < RARE or name):
                picked.setdefault(word.lower(), (zipf, word))
            start = False
    out = [n for n in dict.fromkeys(names) if n not in NOT_NAMES]
    seen = {n.lower() for n in out}
    out += [w for _, w in sorted(v for k, v in picked.items() if k not in seen)]
    return out[:CAP]


def book_keyterms(doc):
    """keyterms() for a stored book doc ({"book": [Book2 JSON]})."""
    book = doc["book"][0]["Book"]
    lines = [l["Dialogue"] for page in book["Pages"].values() for l in page.get("text", [])]
    return keyterms(lines, [c["Name"] for c in book.get("Characters", [])])


if __name__ == "__main__":
    assert keyterms(["Wilbur met Zibbly in Paris.", "The pig ran to the barn."], ["Wilbur", "Narrator"]) == ["Wilbur", "Zibbly", "Paris"]
    assert keyterms(["“Zoe’s hat!” said Zoe."], []) == ["Zoe"], "possessive folded, one entry"
    assert keyterms(["<emphasis level='strong'>Hi</emphasis> there."], []) == [], "tags stripped"
    assert keyterms(["A POCKET FOR CORDUROY", "I’ve said “Next, please.”"], []) == ["CORDUROY"], "all caps and I skipped"
    print("ok")
