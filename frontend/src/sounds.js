// Reading sound effects via Web Audio (iPad ignores audio.volume). unlockSounds() must run on a tap.

// Sound modes (Sounds menu), kept per device; effects: 'off' | 'pause' (at the next pause point) | 'end' (after the sentence)
export const NO_SOUNDS = { setting: false, effects: 'off', music: false }
export function loadModes() {
  try {
    const modes = { ...NO_SOUNDS, ...JSON.parse(localStorage.getItem('soundModes')) }
    if (modes.effects === 'line' || modes.effects === 'word') modes.effects = 'pause' // older settings
    return modes
  } catch { return NO_SOUNDS }
}
export function saveModes(modes) {
  try { localStorage.setItem('soundModes', JSON.stringify(modes)) } catch { /* private mode: not remembered */ }
}

const EFFECT = 0.05
export const TURN_EFFECT = 0.01 // page-flip cue, quieter than other effects (tune by ear)
const LOOP = 0.02
const MUSIC = 0.02 // mood music, under the narrator (tune by ear)
// Mood change, in seconds (tune by ear): the old track quiets over MUSIC_FADE_OUT; the new one waits MUSIC_GAP,
// so the change is heard, then rises over MUSIC_FADE_IN
const MUSIC_FADE_OUT = 2
const MUSIC_GAP = 1
const MUSIC_FADE_IN = 2
const LOOP_TURNING = 0.006 // page read, waiting for the turn: eased down so the page-flip cue covers the change
const TURNING_FADE = 1.5 // seconds to ease down to it
const LOOP_DUCK = 0.4 // loop volume x this while a sound effect plays (0.4 = about -8 dB)
const VOICE_DUCK = 0.25 // music and loop x this while a voice speaks, music also while an effect plays (0.5 = about -6 dB). Tune by ear.
const MAX_BOOST = 100 // +40 dB: some generated sounds come out near-silent (-70 dB); 1/peak still stops clipping
const FADE = 0.5

const ctx = new (window.AudioContext || window.webkitAudioContext)()
export const unlockSounds = () => ctx.resume().catch(() => {})

// Mix bus: effects and loops → master → compressor → speakers. Tune by ear.
// The narrator stays a plain <audio>: routed in with createMediaElementSource, Safari cut each line's first syllable.
const comp = ctx.createDynamicsCompressor()
comp.threshold.value = -12 // dB where squashing starts
comp.knee.value = 12
comp.ratio.value = 4 // keep moderate: higher lifts quiet tails into the mic
comp.attack.value = 0.005
comp.release.value = 0.25
const master = ctx.createGain()
master.connect(comp).connect(ctx.destination)

// A soft "ding" made here (no file to fetch): a bell-like sine and its octave, fading out over DING_S. Tune by ear.
export const DING = 0.06
const DING_S = 1.2
export function ding(level = DING) {
  const t = ctx.currentTime
  for (const [freq, share] of [[1319, 1], [2637, 0.25]]) { // E6 and its octave, quieter
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(level * share, t + 0.01) // quick attack, no click
    gain.gain.exponentialRampToValueAtTime(0.0001, t + DING_S)
    osc.connect(gain).connect(master)
    osc.start(t)
    osc.stop(t + DING_S)
  }
}

// Live mic loudness (RMS of the latest ~20 ms) for the reader's waveform. Not connected to the speakers.
export function micMeter(track) {
  const src = ctx.createMediaStreamSource(new MediaStream([track]))
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  src.connect(analyser)
  const buf = new Float32Array(analyser.fftSize)
  return {
    level() {
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (const v of buf) sum += v * v
      return Math.sqrt(sum / buf.length)
    },
    stop: () => src.disconnect(),
  }
}

const buffers = new Map() // sound id -> Promise<AudioBuffer>
function load(sound) {
  if (!buffers.has(sound.id)) {
    buffers.set(sound.id, fetch(sound.url ?? `/sounds/file/${sound.id}.mp3`)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer() })
      .then((b) => ctx.decodeAudioData(b))
      .catch((e) => { buffers.delete(sound.id); throw e })) // retried next time
  }
  return buffers.get(sound.id)
}
// Fetch and decode ahead
export const preload = (list) => list.forEach((s) => s && load(s).catch(() => {}))

// Loudness: RMS of the loudest fifth of 50 ms windows, plus the peak
function loudness(buffer) {
  const data = buffer.getChannelData(0)
  const size = Math.max(1, Math.round(buffer.sampleRate * 0.05))
  const windows = []
  let peak = 0
  for (let at = 0; at < data.length; at += size) {
    let sum = 0
    let n = 0
    for (let i = at; i < Math.min(at + size, data.length); i += 4, n++) {
      sum += data[i] * data[i]
      peak = Math.max(peak, Math.abs(data[i]))
    }
    windows.push(sum / Math.max(n, 1))
  }
  windows.sort((a, b) => b - a)
  const top = windows.slice(0, Math.max(1, Math.ceil(windows.length / 5)))
  return { rms: Math.sqrt(top.reduce((a, b) => a + b, 0) / top.length) || 1e-4, peak: peak || 1e-4 }
}

// Play `sound` levelled to `target` (capped by MAX_BOOST and the peak). Resolves to { src, gain, full }.
function start(sound, target, loop, fadeIn = false) {
  const gain = ctx.createGain()
  gain.gain.value = 0
  gain.connect(master)
  return load(sound).then((buffer) => {
    const { rms, peak } = loudness(buffer)
    const full = Math.min(MAX_BOOST, target / rms, 1 / peak)
    if (!fadeIn) gain.gain.value = full
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.loop = loop
    src.connect(gain)
    src.start()
    return { src, gain, full }
  })
}

const effects = new Set()
// Resolves when the effect ends (or is stopped), or at once if there is none or it fails to load
export function playEffect(sound, why, target = EFFECT) {
  if (!sound) return Promise.resolve()
  console.log(`[sfx] ${sound.keyword} (${why})`)
  return start(sound, target, false)
    .then((e) => new Promise((done) => {
      effects.add(e)
      fitLoop(0.05) // duck the background under the effect, quickly
      fitMusic(0.1) // and the music, like under a voice
      const end = () => {
        if (effects.delete(e)) { fitLoop(0.3); fitMusic(0.3) } // back up, gently, once no effect is playing
        done()
      }
      e.src.onended = end
      setTimeout(end, (e.src.buffer.duration + 1) * 1000) // in case onended never comes (audio suspended)
    }))
    .catch((e) => console.log(`[sfx] ${sound.keyword} failed:`, e))
}

let loop = null // { sound, playing: Promise<{src, gain}> }
let voiceOn = false // a line is being spoken (AI voice or the reader's turn): see setVoiceDuck
const voiceDuck = () => (voiceOn ? VOICE_DUCK : 1)
const musicDuck = () => (voiceOn || effects.size ? VOICE_DUCK : 1) // music dips under a voice or an effect alike
let level = 'full' // the loop's level: 'full' | 'turning' (waiting for the page turn)
const LEVELS = { full: LOOP, turning: LOOP_TURNING }
const levelOf = (full) => full * LEVELS[level] / LOOP * (effects.size ? LOOP_DUCK : 1) * voiceDuck()
// move the playing loop to its level; fade: time constant in seconds (~95% there after 3x)
const fitLoop = (fade) => loop?.playing.then(({ gain, full }) => gain.gain.setTargetAtTime(levelOf(full), ctx.currentTime, fade), () => {})
function fadeOut({ src, gain }, seconds = FADE) {
  gain.gain.setTargetAtTime(0, ctx.currentTime, seconds / 3)
  src.stop(ctx.currentTime + seconds)
}
// Page background loop; null stops it, a new one crossfades
const LOOP_RETRIES = 3 // a loop that fails to load is tried again this many times,
const LOOP_RETRY_MS = 3000 // this far apart
let wanted = null // the loop last asked for: a pending retry only runs if it's still this one
export function setLoop(sound, tries = 0) {
  wanted = sound
  if (loop?.sound.id === sound?.id) return
  loop?.playing.then(fadeOut, () => {})
  loop = null
  if (!sound) return
  console.log(`[sfx] loop ${sound.keyword}${tries ? ` (retry ${tries})` : ''}`)
  const playing = start(sound, LOOP, true, true)
  playing.then(({ gain, full }) => gain.gain.setTargetAtTime(levelOf(full), ctx.currentTime, FADE / 3),
    (e) => {
      console.log(`[sfx] loop ${sound.keyword} failed:`, e)
      if (loop?.playing !== playing) return // replaced meanwhile
      loop = null // not "already playing": the same sound can be asked for again
      if (tries < LOOP_RETRIES) setTimeout(() => { if (!loop && wanted?.id === sound.id) setLoop(sound, tries + 1) }, LOOP_RETRY_MS)
    })
  loop = { sound, playing }
}
// Background level: eased down while waiting for the page turn (and ducked under effects: see playEffect)
export function setLoopLevel(name) {
  if (name === level) return
  level = name
  fitLoop(name === 'turning' ? TURNING_FADE / 3 : 0.1)
}
// Mood music: one track per page mood, in output/bgm/<set>/<set><name>.mp3; each book has its set (Book.Music, mood.py)
const BGM = { anger: 'Anger', fear: 'Fear', happiness: 'Happiness', neutral: 'Neutral', sadness: 'Sadness', surprise: 'Surprise',
  'negative surprise': 'Surprise', 'positive surprise': 'Surprise' } // the two old surprises: books labeled before they merged
export function musicFor(mood, set) {
  const name = BGM[mood] ?? BGM.neutral // no mood yet: neutral
  const v = set ?? 'V1' // no set yet (not summarized): the first
  return { id: `bgm:${v}:${name}`, keyword: `bgm ${v} ${mood ?? 'neutral'}`, url: `/bgm/${v}/${encodeURIComponent(v + name)}.mp3` }
}
let music = null // { sound, playing }
const tracks = new Set() // music still sounding, fading ones included: stopAll cuts them all
let era = 0 // bumped by stopAll: music asked for before it stays silent
// Play the mood track; the same one keeps playing, a new one crossfades, null fades out.
// ponytail: no retries; borrow setLoop's if loads fail in practice
export function setMusic(sound) {
  if (music?.sound.id === sound?.id) return
  const old = music
  const mine = era
  const out = () => { old?.playing.then((h) => { if (era === mine) fadeOut(h, MUSIC_FADE_OUT) }, () => {}) }
  music = null
  if (!sound) return out()
  console.log(`[sfx] music ${sound.keyword}`)
  const playing = start(sound, MUSIC, true, true)
  playing.then((h) => {
    if (era !== mine) return h.src.stop() // loaded after leaving the book
    tracks.add(h)
    h.src.onended = () => tracks.delete(h)
    h.gain.gain.setTargetAtTime(h.full * musicDuck(), ctx.currentTime + MUSIC_GAP, MUSIC_FADE_IN / 3)
  },
    (e) => { console.log(`[sfx] music ${sound.keyword} failed:`, e); if (music?.playing === playing) music = null })
  playing.then(out, out) // the old track fades only once the new one plays (or fails to): an overlap, no gap
  music = { sound, playing }
}
// Move the current track to its level (musicDuck); fade: time constant in seconds
function fitMusic(fade) {
  const cur = music
  cur?.playing.then((h) => {
    if (music !== cur) return // replaced: the new track's fade-in reads musicDuck; the old one keeps fading out
    h.gain.gain.cancelScheduledValues(ctx.currentTime) // drops a pending MUSIC_GAP rise
    h.gain.gain.setTargetAtTime(h.full * musicDuck(), ctx.currentTime, fade)
  }, () => {})
}
// Music and loop dip while a voice speaks: down fast, back up gently
export function setVoiceDuck(on) {
  if (on === voiceOn) return
  voiceOn = on
  const fade = on ? 0.1 : 0.3
  fitLoop(fade)
  fitMusic(fade)
}
// Leaving the book: music stops at once (fades are for mood changes and pauses inside the book)
export function stopAll() {
  voiceOn = false
  setLoop(null)
  era++
  music = null
  tracks.forEach(({ src }) => src.stop())
  tracks.clear()
  effects.forEach(({ src }) => src.stop())
  effects.clear()
}
