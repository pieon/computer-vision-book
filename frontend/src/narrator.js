// One shared <audio> for narration. iOS plays sound only from a tap, so unlock() runs on the tap that opens a book.
export const narrator = new Audio()
// the other voices of a group line ("Bram and Papa", "Teacher, Principal and Mom"), with the narrator: one per agent voice
const chorus = Array.from({ length: 6 }, () => new Audio())
export const singers = [narrator, ...chorus]

// 10 ms of silence (8 kHz, 8-bit WAV)
const SILENCE = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA=='

export function unlock() {
  for (const a of singers) {
    a.src = SILENCE
    a.play().catch(() => {}) // AbortError from the first line is fine
  }
}

// Play `audio`, ignoring the AbortError a newer src or pause() causes
export function play(audio, what = 'play') {
  audio.play().catch((e) => { if (e.name !== 'AbortError') console.log(`[tts] ${what} failed:`, e) })
}
