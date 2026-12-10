// One shared <audio> for narration. iOS plays sound only from a tap, so unlock() runs on the tap that opens a book.
export const narrator = new Audio()
export const chorus = new Audio() // the second voice of a duet line ("Bram and Papa"), with the narrator

// 10 ms of silence (8 kHz, 8-bit WAV)
const SILENCE = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA=='

export function unlock() {
  for (const a of [narrator, chorus]) {
    a.src = SILENCE
    a.play().catch(() => {}) // AbortError from the first line is fine
  }
}

// Play `audio`, ignoring the AbortError a newer src or pause() causes
export function play(audio, what = 'play') {
  audio.play().catch((e) => { if (e.name !== 'AbortError') console.log(`[tts] ${what} failed:`, e) })
}
