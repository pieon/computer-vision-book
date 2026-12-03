"""voiced() compresses and levels a TTS clip. Run: python -m backend.routes.test_tts_voiced"""
import io
import os
import tempfile
import wave

import numpy as np

from backend.routes.tts import PEAK_DB, TARGET_DB, voiced

RATE = 24000


def db(v):
    return 20 * np.log10(np.sqrt(np.mean(v * v)))


# 1 s of quiet tone, a 0.2 s loud burst, then 1 s quiet again
t = np.arange(int(RATE * 2.2)) / RATE
x = 0.02 * np.sin(2 * np.pi * 220 * t)
burst = slice(RATE, int(RATE * 1.2))
x[burst] = 0.6 * np.sin(2 * np.pi * 220 * t[burst])
quiet = slice(RATE // 4, RATE * 3 // 4)

with tempfile.TemporaryDirectory() as tmp:
    path = os.path.join(tmp, "clip.wav")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((x * 32767).astype("<i2").tobytes())
    with wave.open(io.BytesIO(voiced(path))) as w:
        assert (w.getframerate(), w.getnchannels(), w.getnframes()) == (RATE, 1, len(x)), w.getparams()
        y = np.frombuffer(w.readframes(w.getnframes()), "<i2") / 32768

peak = 20 * np.log10(np.abs(y).max())
assert peak <= PEAK_DB + 0.01, f"peak {peak:.2f} dB"
assert abs(db(y) - TARGET_DB) < 1, f"rms {db(y):.2f} dB"  # the limiter takes a little off
gap_in, gap_out = db(x[burst]) - db(x[quiet]), db(y[burst]) - db(y[quiet])
assert gap_out < gap_in - 6, f"not compressed: burst {gap_in:.1f} dB over quiet -> {gap_out:.1f} dB"
print(f"ok: rms {db(y):.1f} dB, peak {peak:.1f} dB, burst over quiet {gap_in:.1f} -> {gap_out:.1f} dB")
