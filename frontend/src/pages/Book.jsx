import { useEffect, useRef, useState } from 'react'
import { getBook, getJson, remove, request, ttsUrl } from '../api.js'
import { snap, startCamera } from '../camera.js'
import { NextIcon, NextPageIcon, PauseIcon, PlayIcon, PrevIcon, PrevPageIcon, SettingsIcon } from '../components/icons.jsx'
import { narrator, play, singers } from '../narrator.js'
import { speakersOf } from '../speakers.js'
import { loadModes, musicFor, playEffect, preload, saveModes, setLoop, setLoopLevel, setMusic, setVoiceDuck, stopAll } from '../sounds.js'
import BookEditor from './BookEditor.jsx'
import PagePick from './PagePick.jsx'
import CropPhotos from './CropPhotos.jsx'
import { isRead, readWords, sameWord, splitAtPause, talkIn, variants, words } from '../reading.js'
import { ORB_SURE } from '../fallback.js'
import { watchTurn } from '../turn.js'
import { VoiceAgent, agentOf, mouthOpen, READER } from '../components/VoiceAgent.jsx'

const OPAL = agentOf('Aoede') // Orange Opal asks the follow-up questions
import { MicWave } from '../components/MicWave.jsx'

// Stream the mic to /listen (Deepgram). Returns a stop function.
function listen(mic, reading, book, onText) {
  let recorder
  const query = new URLSearchParams({ reading, book }) // book: for Home's reading time
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/listen?${query}`)
  socket.onopen = () => {
    console.log('[stt] connected')
    recorder = new MediaRecorder(new MediaStream([mic]), { mimeType: 'audio/webm' })
    let sending = Promise.resolve()
    recorder.ondataavailable = (e) => {
      sending = sending
        .then(() => e.data.arrayBuffer())
        .then((bytes) => { if (socket.readyState === WebSocket.OPEN) socket.send(bytes) })
        .catch((err) => console.log('[stt] chunk failed:', err))
    }
    recorder.start(100) // a webm/opus chunk every 100 ms
  }
  socket.onmessage = (e) => {
    const { transcript, final } = JSON.parse(e.data)
    console.log('[stt]', final === 'end' ? 'utterance end' : final ? 'final:' : 'interim:', transcript)
    onText(transcript, final)
  }
  socket.onclose = (e) => console.log('[stt] closed', e.code)
  return () => {
    if (recorder?.state === 'recording') recorder.stop()
    socket.close()
  }
}

// The line with the words at these positions (as words() counts them) marked as read
function karaoke(text, readAt) {
  let at = 0
  return text.split(/(\s+)/).map((piece, k) => {
    const start = at
    at += words(piece).length
    const read = readAt.some((i) => i >= start && i < at)
    return <span key={k} className={read ? 'reader-said' : undefined}>{piece}</span>
  })
}

// Unsure ORB replies in a row (~6 s) before asking to bring the book closer
const SHOW_BOOK_AFTER = 12
const SOUNDS_CHECK_MS = 5000 // sounds still being made: check this often,
const SOUNDS_WAIT_MS = 5 * 60 * 1000 // for at most this long
const NEXT_SHOT_MS = 1000 // Next page photo delay, so the hand is gone

const constraints = { video: { facingMode: 'user', width: { ideal: 4032 }, height: { ideal: 3024 } }, audio: { echoCancellation: true, noiseSuppression: true } }
// startPage: the page to open on (from Home)
export default function Book({ id, cast, onBack, startPage = 0 }) {
  // The agent voices of a line: two for a duet ("Bram and Papa"); none if the reader is one of them (their line)
  const voicesOf = (l) => {
    const voices = speakersOf(l?.Character ?? '', Object.keys(cast)).map((n) => cast[n] || '')
    return voices.includes('') ? [] : [...new Set(voices)]
  }
  const voiceOf = (l) => voicesOf(l)[0] || ''
  const [pages, setPages] = useState(null) // [{img, text: [{Character, Dialogue}]}]
  const [error, setError] = useState('')
  const [index, setIndex] = useState(startPage)
  const [line, setLine] = useState(0)
  const [camStatus, setCamStatus] = useState('Starting camera...')
  const videoRef = useRef(null)
  const lineRef = useRef(null)
  const tracking = useRef(null) // the child line being matched, or null
  const heard = useRef('')
  const gap = useRef(false) // line just read, next one not tracked yet
  const held = useRef('') // speech in that gap, replayed on the next line
  const early = useRef([]) // words of a short line read on an interim: its final repeats them, so they are dropped there
  const pageDone = useRef(null)
  const lineDoneRef = useRef(null)
  const [turnWait, setTurnWait] = useState(false) // waiting for the real page turn
  const [finished, setFinished] = useState(false)
  const pageId = useRef(0) // drops late questions
  const asked = useRef([])
  const [question, setQuestion] = useState(null)
  const [askBook, setAskBook] = useState(false)
  const [mic, setMic] = useState(null) // mic track, for the reader's waveform
  const [cheer, setCheer] = useState(false) // reader waveform bounces after a read line
  const [showText, setShowText] = useState(false)
  const [readAt, setReadAt] = useState([]) // karaoke: positions of the current line's words read
  const [showCam, setShowCam] = useState(true) // camera view; the camera keeps running for page turns either way
  const [pageView, setPageView] = useState('stage') // page photo: 'stage' (background) | 'thumb' (bottom-left corner)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  useEffect(() => { pausedRef.current = paused }, [paused])
  const reading = useRef(`${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}_${id}`)

  // Track the reading progress.
  function onText(text, final) {
    const ws = wordSound.current
    if (ws && !ws.narrated && !pausedRef.current && words(text).some((w) => sameWord(ws.word, w))) {
      wordSound.current = null
      playEffect(ws.sound, `said "${ws.word}"`)
    }
    if (tracking.current && !pausedRef.current) setReadAt(readWords(tracking.current.line, `${heard.current} ${text}`))
    // Short line (3 words or fewer), every word heard exactly in an interim: read now. Deepgram can hold a
    // short final 1-3 s ("he said" repeated as an interim); a long line tolerates a misheard word, so it waits.
    const t = tracking.current
    if (!final && t && !t.sound && !pausedRef.current && t.variants[0].length <= 3) {
      const r = isRead(t.variants, `${heard.current} ${text}`)
      if (r.read && !r.missed.length && r.matches.every((m) => m.book === m.heard)) {
        console.log('[track] read on interim:', text)
        early.current = words(text)
        return lineRead()
      }
    }
    if (!final || pausedRef.current) return
    if (early.current.length) { // the final of a line read on an interim: keep only what came after it
      const said = words(text)
      let k = 0
      while (k < early.current.length && k < said.length && sameWord(early.current[k], said[k])) k++
      early.current = []
      text = said.slice(k).join(' ')
      if (!text) return
    }
    if (!tracking.current && pageDone.current) { // page done: speech is talk
      const said = words(text)
      console.log('[track] page done | talk:', text)
      if (said.length >= 2) utter.current.ask = pageDone.current
      return
    }
    if (!tracking.current) {
      if (gap.current) held.current += ` ${text}`
      return
    }
    // sound line (Onomatopoeia): any final from the reader counts as read
    if (tracking.current.sound) {
      console.log('[track] sound read:', text)
      return lineRead()
    }
    heard.current += ` ${text}`
    const { variants: lineVariants, line, pageText, img, ahead, next } = tracking.current
    const result = isRead(lineVariants, heard.current)
    const extra = talkIn(lineVariants, next, text)
    const jump = result.read ? null : ahead.find((a) => isRead(a.variants, heard.current).read)
    console.log('[track]', result.read ? `read (${result.how})` : 'not yet', `${Math.round(result.share * 100)}%`,
      result.matches.map((m) => (m.book === m.heard ? m.book : `${m.book}~${m.heard}`)).join(' '),
      ' | not the line:', result.unmatched.join(' '), ' | talk:', extra.join(' '),
      jump ? `| jumped to line ${jump.at + 1}` : '')
    if (extra.length) utter.current.ask = { line, pageText, img } // asked at the utterance's end
    if (!result.read && !jump) return
    lineRead(jump?.at, !result.read)
  }

  // The tracked line is read (or line `jumpTo` was read instead): cheer, then the next line
  function lineRead(jumpTo, jumped = false) {
    // line read without its keyword heard (e.g. 50% + last two words): play the effect now
    const pending = wordSound.current
    if (!jumped && pending && !pending.narrated) {
      wordSound.current = null
      playEffect(pending.sound, `line read, "${pending.word}" not heard`)
    }
    if (!jumped) playEnd('line read')
    tracking.current = null
    gap.current = true
    setCheer(true)
    setTimeout(() => { setCheer(false); lineDoneRef.current(jumpTo) }, 700)
  }

  // One spoken thought = the finals until Deepgram's UtteranceEnd (1 s with no words). Any talk in it: ask about all of it.
  const utter = useRef({ text: '', ask: null }) // ask = context (line, pageText, img) of its latest talk
  function onStt(text, final) {
    if (final === 'end') return sendUtterance()
    if (final && !pausedRef.current) utter.current.text += ` ${text}` // here, not in onText: held speech replays through onText
    onText(text, final)
  }
  function sendUtterance() {
    const { text, ask } = utter.current
    utter.current = { text: '', ask: null }
    if (ask) askQuestion({ ...ask, said: text.trim() })
  }

  // Follow-up question, in the background
  const asking = useRef(false)
  function askQuestion({ line, pageText, img, said }) {
    if (asking.current) return console.log('[question] skipped, one is already on its way:', said)
    asking.current = true
    const forPage = pageId.current
    request('/question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_text: pageText, line, book: id, page_img: img, said, asked: asked.current, reading: reading.current }),
    })
      .then(({ question: q }) => {
        console.log('[question]', q || '(none)')
        if (!q || forPage !== pageId.current) return
        asked.current.push(q)
        setQuestion(q)
      })
      .catch((e) => console.log('[question] failed:', e))
      .finally(() => { asking.current = false })
  }

  const load = () => getBook(id)
    .then((book) => Object.entries(book.Pages).map(([key, p]) => ({ ...p, key })))
  useEffect(() => {
    load().then((ps) => { setPages(ps); setIndex((i) => Math.min(i, ps.length - 1)) }).catch((e) => setError(e.message))
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sounds still being made (e.g. just scanned): every 5 s, fill in pages that got theirs, for at most 5 minutes
  const waitingForSounds = !!pages?.some((p) => !p.sounds)
  useEffect(() => {
    if (!waitingForSounds) return
    const until = Date.now() + SOUNDS_WAIT_MS
    const timer = setInterval(() => {
      if (Date.now() > until) return clearInterval(timer) // a page whose pick failed stays without sounds
      load()
        .then((fresh) => {
          const made = Object.fromEntries(fresh.map((p) => [p.key, p.sounds]))
          setPages((ps) => ps.map((p) => (!p.sounds && made[p.key] ? { ...p, sounds: made[p.key] } : p)))
        })
        .catch((e) => console.log('[sfx] sound check failed:', e))
    }, SOUNDS_CHECK_MS)
    return () => clearInterval(timer)
  }, [id, waitingForSounds]) // eslint-disable-line react-hooks/exhaustive-deps

  // Save where reading is, for Home's Last Read Book
  useEffect(() => {
    if (!pages) return
    request(`/books/${id}/reading`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: index, finished, cast }) }).catch((e) => console.log('[reading] not saved:', e))
  }, [pages, index, finished]) // eslint-disable-line react-hooks/exhaustive-deps

  const [editing, setEditing] = useState(false)
  const wasPaused = useRef(false)
  function openEdit() {
    wasPaused.current = paused
    setPaused(true)
    setEditing(true)
  }
  function closeEdit() {
    load()
      .then((ps) => { setPages(ps); setLine((l) => Math.min(l, Math.max(0, ps[index].text.length - 1))) })
      .catch((e) => window.alert(`Couldn't reload the book: ${e.message}`))
      .finally(() => { setEditing(false); setPaused(wasPaused.current) })
  }
  
  // Camera + mic while the book is open
  useEffect(() => {
    let stopListening
    const stopCamera = startCamera(
      videoRef.current,
      constraints,
      (s) => { setCamStatus(''); setMic(s.getAudioTracks()[0]); stopListening = listen(s.getAudioTracks()[0], reading.current, id, onStt) },
      (e) => { setCamStatus(`Camera/mic unavailable: ${e.name}`); console.log('[mic] failed:', e) },
    )
    return () => {
      stopListening?.()
      stopCamera()
    }
  }, [id])

  const page = pages?.[index]
  const current = page?.text[line]
  const pageText = page?.text.map((l) => l.Dialogue).join('\n') ?? ''
  const lastLine = !page || line >= page.text.length - 1
  const atEnd = pages && index === pages.length - 1 && lastLine
  // Voice row: one agent per voice, with its characters
  const agents = Object.entries(cast).reduce((list, [name, voice]) => {
    if (!voice || name === 'Onomatopoeia' || !agentOf(voice)) return list
    const at = list.find((a) => a.voice === voice)
    if (at) at.names.push(name)
    else list.push({ voice, agent: agentOf(voice), names: [name] })
    return list
  }, [])
  const speaking = !turnWait && !finished ? voicesOf(current) : []
  // reader's turn: the voice that just spoke looks down at the reader's waveform
  const handFrom = current && !voiceOf(current) && !turnWait && !finished ? voiceOf(page.text[line - 1]) : ''

  // Line `at` (default: this one) is done: next line, or wait for the page turn
  function lineDone(at = line) {
    const last = !page || at >= page.text.length - 1
    if (last) gap.current = false // page end: speech in the cheer is not the next page
    if (last) pageDone.current = { line: page.text[at]?.Dialogue ?? '', pageText, img: page.img }
    if (last && index === pages.length - 1) return setFinished(true)
    if (last) return setTurnWait(true)
    setLine(at + 1)
  }
  function prev() {
    gap.current = false
    setLine(line - 1)
    setTurnWait(false)
    setFinished(false)
    pageDone.current = null
  }
  function skipLine() {
    tracking.current = null
    gap.current = false
    for (const a of singers) {
      a.onended = a.onerror = null
      a.pause()
    }
    lineDone()
  }


  function goPage(i) {
    gap.current = false
    setIndex(i)
    setLine(0)
    setFinished(false)
  }
  useEffect(() => { lineDoneRef.current = lineDone })

  // Decision-model turn, in order: snap the book, ask which page (PagePick), then mark the book in the photo (CropPhotos)
  const [confirm, setConfirm] = useState(null) // { blob, url, page } while PagePick is open
  const [marking, setMarking] = useState(null) // { blob, url, page } being cropped, after a turn
  function decisionTurn(video, p) {
    setPaused(true)
    snap(video, (s) => setConfirm({ ...s, page: p })) // frame grabbed now; PagePick opens once the photo exists
  }
  function pick(i) {
    goPage(i)
    setConfirm(null)
    setMarking({ ...confirm, page: i })
  }
  // Next page button: no PagePick; pause, snap after NEXT_SHOT_MS, then mark the book in the photo (CropPhotos)
  function nextPage() {
    const p = index + 1
    goPage(p)
    // setPaused(true)
    const video = videoRef.current
    // setTimeout(() => {
    //   if (video?.videoWidth && video.srcObject?.active) snap(video, (s) => setMarking({ ...s, page: p }))
    //   else setPaused(false)
    // }, NEXT_SHOT_MS)
  }
  const leave = () => onBack()

  // New line: match only the reader's lines
  useEffect(() => {
    heard.current = ''
    setReadAt([])
    const upcoming = page?.text.map((l, at) => ({ at, l })).filter(({ at, l }) => at > line && !voiceOf(l)).slice(0, 3) ?? []
    tracking.current = current && !voiceOf(current)
      ? {
          variants: variants(current.Dialogue), line: current.Dialogue, pageText, img: page.img,
          sound: current.Character === 'Onomatopoeia', // any final reads it: see onText
          // the next 2 lines, any length: reading one skips ahead to it
          ahead: upcoming.slice(0, 2).map(({ at, l }) => ({ at, variants: variants(l.Dialogue) })),
          // next lines as one text, short ones too: reading them is not talk
          next: variants(upcoming.map(({ l }) => l.Dialogue).join(' ')),
        }
      : null
    // speech heard while the last line's cheer played: replay it on this line (dropped for a narrated line or a page end)
    const said = gap.current ? held.current.trim() : ''
    gap.current = false
    held.current = ''
    if (said && tracking.current) onText(said, true)
  }, [current])

  // New page: clear its question state
  useEffect(() => {
    pageId.current++
    asked.current = []
    utter.current = { text: '', ask: null }
    pageDone.current = null
    setQuestion(null)
    setTurnWait(false)
  }, [index])

  useEffect(() => {
    if (!page || page.text.length) return
    pageDone.current = { line: '', pageText: '', img: page.img }
    if (atEnd) setFinished(true)
    else setTurnWait(true)
  }, [index, pages]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const video = videoRef.current
    if (paused || !turnWait || !video?.videoWidth) return
    const query = new URLSearchParams({ book: id, page: index, reading: reading.current })
    const goTo = (p, by) => {
      setIndex(p)
      setLine(0)
      if (modesRef.current.cues) playEffect(cuesRef.current.turn, 'cue: page turned')
      if (by === 'decision') decisionTurn(video, p)
    }
    // unsure ORB replies in a row, for the "see the book" bubble
    let unsure = 0
    const onOrb = ({ page: p, scores }) => {
      unsure = p !== index || (scores[index]?.inliers ?? 0) >= ORB_SURE ? 0 : unsure + 1
      setAskBook(unsure >= SHOW_BOOK_AFTER)
    }
    const stopTurn = watchTurn(video, query, index, goTo, onOrb)
    return () => { stopTurn(); setAskBook(false) }
  }, [paused, turnWait, index, id])

  // Sound effects, in the modes picked in the Sounds menu (sounds.js)
  const [modes, setModes] = useState(loadModes)
  const modesRef = useRef(modes)
  useEffect(() => { modesRef.current = modes; saveModes(modes) }, [modes])
  const cuesRef = useRef({})
  useEffect(() => {
    if (modes.cues && !cuesRef.current.turn) getJson('/sounds/cues').then((c) => { cuesRef.current = c }).catch((e) => console.log('[sfx] cues failed:', e))
  }, [modes.cues])
  useEffect(() => stopAll, []) // leaving stops everything
  const sounds = page?.sounds
  // preload this page's and the next page's sounds
  const nextSounds = pages?.[index + 1]?.sounds
  useEffect(() => {
    preload([sounds, nextSounds].flatMap((s) => [s?.setting, ...Object.values(s?.lines ?? {})]))
  }, [sounds, nextSounds])
  // keeps playing while waiting for the page turn: image-only pages wait from the start
  useEffect(() => { setLoop(modes.setting && !paused && !confirm && !marking && !finished ? sounds?.setting ?? null : null) }, [modes.setting, paused, confirm, marking, finished, sounds])
  // Mood music: the page's main mood (mood.choice); one track runs on across pages of the same mood
  const mood = page && (page.mood?.choice ?? 'neutral')
  const nextMood = pages?.[index + 1]?.mood?.choice
  useEffect(() => { if (modes.music) preload([musicFor(nextMood)]) }, [modes.music, nextMood])
  useEffect(() => { setMusic(modes.music && mood && !paused && !confirm && !marking && !finished ? musicFor(mood) : null) }, [modes.music, mood, paused, confirm, marking, finished])
  // background level: eased down once the page is read (image-only pages wait for the turn from the start: full there)
  useEffect(() => { setLoopLevel(turnWait && page?.text.length ? 'turning' : 'full') }, [turnWait]) // eslint-disable-line react-hooks/exhaustive-deps
  const wordSound = useRef(null) // pending word-timed effect
  const endSound = useRef(null) // reader line's effect, played when the line is read ('pause' and 'end' modes)
  const afterEffect = useRef(null) // that effect's end; the next narrated line waits for it
  function playEnd(why) {
    const sound = endSound.current
    endSound.current = null
    if (sound) afterEffect.current = playEffect(sound, why) // reader lines only
  }
  // A voiced line as clips: in 'pause' mode a line with an effect is split at the pause after the effect's word
  const partsOf = (l, sound) => (sound && modesRef.current.effects === 'pause' ? splitAtPause(l.Dialogue, sound.word) : [l.Dialogue, ''])
  useEffect(() => {
    const sound = sounds?.lines?.[line]
    wordSound.current = null
    endSound.current = null
    if (!sound || !current || pausedRef.current) return
    if (modes.effects === 'pause' || modes.effects === 'end') { if (!voiceOf(current)) endSound.current = sound; return } // narrated: see the narration effect
    if (modes.effects !== 'word') return
    const word = words(sound.word)[0]
    const all = words(current.Dialogue)
    wordSound.current = { sound, word, narrated: !!voiceOf(current), at: Math.max(0, all.indexOf(word)) / all.length }
  }, [current]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (finished && modes.cues) playEffect(cuesRef.current.end, 'cue: book finished') }, [finished]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (askBook && modes.cues) playEffect(cuesRef.current.ask, 'cue: see the book') }, [askBook]) // eslint-disable-line react-hooks/exhaustive-deps

  // Tap Orange Opal to hear the question, in her voice; she talks while it plays
  const questionAudio = useRef(null)
  const [questionPlaying, setQuestionPlaying] = useState(false)
  const [questionHint, setQuestionHint] = useState(false) // bubble: "I have a question!" for 4 s, then shrinks to "?"
  useEffect(() => {
    if (!question) return
    const audio = questionAudio.current = new Audio(ttsUrl(question, OPAL.voice))
    audio.onplaying = () => setQuestionPlaying(true)
    audio.onpause = () => setQuestionPlaying(false)
    audio.onended = () => setQuestion(null) // asked: Opal leaves
    setQuestionHint(false)
    const t = setTimeout(() => setQuestionHint(true), 4000)
    return () => { clearTimeout(t); audio.pause() }
  }, [question])
  // Music and background dip while a line is spoken (an AI voice, or the reader's whole turn) or Opal asks
  useEffect(() => { setVoiceDuck((!!current && !turnWait && !finished) || questionPlaying) }, [current, turnWait, finished, questionPlaying])
  function playQuestion() {
    const audio = questionAudio.current
    audio.currentTime = 0
    play(audio)
  }

  // Generate narration ahead: the next page's lines, and this page's split clips (whole lines are made at scan time)
  useEffect(() => {
    [index, index + 1].forEach((at) => (pages?.[at]?.text ?? []).forEach((l, i) => {
      const [head, tail] = voiceOf(l) ? partsOf(l, pages[at].sounds?.lines?.[i]) : ['', '']
      if (at === index && !tail) return
      for (const text of [head, tail]) for (const voice of voicesOf(l)) {
        if (text) fetch(ttsUrl(text, voice)).catch((e) => console.log('[tts] prefetch failed:', e))
      }
    }))
  }, [index, pages, modes.effects]) // eslint-disable-line react-hooks/exhaustive-deps

  // Read voiced lines aloud, then move on. With an effect ('pause' mode): the clip up to the pause point,
  // the effect, then the rest once the effect ends. 'end' mode: the effect after the line, then the next line.
  // Waits for a reader line's effect first.
  const [take, setTake] = useState(0) // Redo voice: fetch the clips again
  const seg = useRef({ from: 0, share: 0 }) // the clip playing, as a share of the line's text (progress bar)
  useEffect(() => {
    const voices = voicesOf(current).slice(0, singers.length) // a group: every voice at once
    if (!voices.length) return
    const players = singers.slice(0, voices.length)
    let cancelled = false
    const sound = sounds?.lines?.[line]
    const [head, tail] = partsOf(current, sound)
    const split = !!sound && modesRef.current.effects === 'pause'
    const after = !!sound && modesRef.current.effects === 'end'
    const total = head.length + tail.length || 1
    // `text` in every voice at once; `then` once all have ended (a duet voice that fails counts as ended)
    const start = (text, from, then) => {
      seg.current = { from, share: text.length / total }
      let left = players.length
      const ended = () => { if (--left === 0) then() }
      players.forEach((a, k) => {
        a.onended = ended
        if (k) a.onerror = ended
        a.volume = 1 / Math.sqrt(players.length) // a group about as loud as one voice
        a.src = `${ttsUrl(text, voices[k])}${take ? `&r=${take}` : ''}`
        if (!pausedRef.current) play(a)
      })
    }
    const headDone = () => {
      if (after) return playEffect(sound, 'line end').then(() => { if (!cancelled) lineDoneRef.current() })
      if (!split) return lineDoneRef.current()
      seg.current = { from: head.length / total, share: 0 } // the bar holds during the effect
      playEffect(sound, 'pause point').then(() => {
        if (cancelled) return
        if (tail) start(tail, head.length / total, () => lineDoneRef.current())
        else lineDoneRef.current()
      })
    }
    seg.current = { from: 0, share: 0 }
    narrator.onerror = () => lineDoneRef.current()
    const wait = afterEffect.current ?? Promise.resolve()
    afterEffect.current = null
    wait.then(() => { if (!cancelled) start(head, 0, headDone) })
    return () => {
      cancelled = true
      for (const a of singers) {
        a.onended = a.onerror = null
        a.pause()
        a.volume = 1
      }
    }
  }, [current, take]) // eslint-disable-line react-hooks/exhaustive-deps

  // Redo voice: drop this line's saved clips, then play newly made ones from the start (take: so the audio element fetches again)
  const [redoing, setRedoing] = useState(false)
  async function redoVoice() {
    setRedoing(true)
    singers.forEach((a) => a.pause())
    try {
      const texts = partsOf(current, sounds?.lines?.[line]).filter(Boolean)
      await Promise.all(voicesOf(current).flatMap((voice) => texts.map((text) => remove(ttsUrl(text, voice)))))
      setTake(Date.now())
    } catch (e) {
      console.log('[tts] redo failed:', e)
    } finally {
      setRedoing(false)
    }
  }

  // Voiced line's progress bar, set each frame without a re-render
  const barRef = useRef(null)
  const castRef = useRef(null) // voice row: gets --open for the speaking mouth
  // Reader orb: glows twice on showing up (CSS), and again after 5 s of silence (MicWave onQuiet)
  const meRef = useRef(null)
  const nudge = () => {
    if (pausedRef.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    meRef.current?.querySelector('.cast-agent')?.animate(
      [{}, { boxShadow: '0 0 36px 12px #ffffffa0, inset 0 -6px 14px #0003' }, {}],
      { duration: 1600, iterations: 2, easing: 'ease-in-out' })
  }
  useEffect(() => {
    if (!voiceOf(current)) return
    const players = singers.slice(0, voicesOf(current).length)
    let frame
    const tick = () => {
      // the longest clip of the line's voices
      const { currentTime: t, duration: d, ended } = players.reduce((a, b) => ((b.duration || 0) > (a.duration || 0) ? b : a))
      const clip = ended || !Number.isFinite(d) || !d ? 0 : t / d // through the clip playing; mouth shut between clips
      if (barRef.current) barRef.current.value = seg.current.from + seg.current.share * clip
      castRef.current?.style.setProperty('--open', mouthOpen(seg.current.share && clip).toFixed(3))
      const ws = wordSound.current
      // the effect plays at the first clip's end ('pause', 'end') or at the word's share of it ('word', estimated)
      if (ws?.narrated && clip >= ws.at) {
        wordSound.current = null
        playEffect(ws.sound, `narrated "${ws.word}" at ${Math.round(ws.at * 100)}%`)
      }
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [current])

  // Pause/Play the voiced line
  useEffect(() => {
    const voices = voicesOf(current)
    for (const a of singers.slice(0, voices.length)) {
      if (paused) a.pause()
      else if (!a.ended) play(a)
    }
  }, [paused]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { lineRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [current, showText])

  // the photo as taken, over the dewarped scan (pages scanned before raw photos were kept have only the scan)
  const pagePic = page?.img ? { '--page': `url(/images/${id}/raw/${page.img.replace(/\.\w+$/, '.jpg')}) center / cover no-repeat, url(/images/${id}/${page.img})` } : undefined

  return (
    <div className="reader">
      <div className="reader-head">
        <button type="button" className="btn btn-outline-light" onClick={leave}>To Library</button>
        <div className="reader-head-end">
          <div className="form-check form-switch mb-0">
            <input className="form-check-input" type="checkbox" role="switch" id="show-text"
              checked={showText} onChange={(e) => setShowText(e.target.checked)} />
            <label className="form-check-label" htmlFor="show-text">Show text</label>
          </div>
          {showText && page && (
            <button type="button" className="btn btn-sm btn-outline-light" onClick={openEdit}>Edit</button>
          )}
          <details className="reader-settings">
            <summary aria-label="Settings" title="Settings">{SettingsIcon}</summary>
            <div className="reader-settings-menu">
              <div className="form-check form-switch">
                <input className="form-check-input" type="checkbox" role="switch" id="show-cam"
                  checked={showCam} onChange={(e) => setShowCam(e.target.checked)} />
                <label className="form-check-label" htmlFor="show-cam">Camera view</label>
              </div>
              <fieldset>
                <legend>Page picture</legend>
                {[['stage', 'Background'], ['thumb', 'Corner thumbnail']].map(([v, label]) => (
                  <label className="form-check" key={v}><input className="form-check-input" type="radio" name="page-view"
                    checked={pageView === v} onChange={() => setPageView(v)} /> {label}</label>
                ))}
              </fieldset>
              <fieldset>
                <legend>Sounds</legend>
                <label className="form-check"><input className="form-check-input" type="checkbox" checked={modes.setting}
                  onChange={(e) => setModes({ ...modes, setting: e.target.checked })} /> Page background</label>
                <label className="form-check"><input className="form-check-input" type="checkbox" checked={modes.music}
                  onChange={(e) => setModes({ ...modes, music: e.target.checked })} /> Music (page mood)</label>
                <fieldset>
                  <legend>Line effects</legend>
                  {[['off', 'Off'], ['pause', 'At the next pause'], ['end', 'After the sentence'], ['word', 'On the word']].map(([v, label]) => (
                    <label className="form-check" key={v}><input className="form-check-input" type="radio" name="sfx-effects"
                      checked={modes.effects === v} onChange={() => setModes({ ...modes, effects: v })} /> {label}</label>
                  ))}
                </fieldset>
                <label className="form-check"><input className="form-check-input" type="checkbox" checked={modes.cues}
                  onChange={(e) => setModes({ ...modes, cues: e.target.checked })} /> Cues (turn, end, see the book)</label>
              </fieldset>
            </div>
          </details>
        </div>
      </div>

      {error && <div className="alert alert-danger">Couldn't load book: {error}</div>}
      {!error && !pages && <p>Loading...</p>}
      {page && (
        <div className="reader-text">
          {showText && (page.text.length ? page.text.map((l, i) => (
            <div key={i} ref={i === line ? lineRef : null}
              className={`reader-line${voiceOf(l) ? ' reader-narrator' : ''}${i === line && !turnWait && !finished ? ' reader-current' : ''}`}>
              <span className="reader-speaker">{l.Character}</span>
              <p>{i === line && !voiceOf(l) ? karaoke(l.Dialogue, readAt) : l.Dialogue}</p>
            </div>
          )) : <p className="text-secondary">(No text on this page)</p>)}
        </div>
      )}
      {/* line cue */}
      {/* page thumbnail (Settings) and camera view, above the stage */}
      <div className="reader-previews">
        {pagePic && pageView === 'thumb' && <div className="reader-thumb" style={pagePic} aria-hidden="true" />}
        <div className={`reader-cam${showCam ? '' : ' hidden'}`} aria-hidden={!showCam}>
          <video ref={videoRef} autoPlay playsInline muted />
          {camStatus && <span>{camStatus}</span>}
        </div>
      </div>
      <div className="reader-stage" style={pageView === 'stage' ? pagePic : undefined}>
        {agents.length > 0 && (
          <div className="reader-cast-wrap">
            <p className={`reader-cast-bubble reader-book-bubble${askBook ? ' shown' : ''}`} role="status" aria-hidden={!askBook}>
              Can you bring the book closer?
            </p>
            <div ref={castRef} className={`reader-cast${askBook ? ' looking' : ''}${cheer ? ' cheer' : ''}`}>
              {agents.map(({ voice, agent, names }) => (
                <div key={voice} className={`reader-cast-item${speaking.includes(voice) ?` speaking${paused ? '' : ' talking'}` : ''}${handFrom === voice ? ' handing' : ''}`}>
                  <VoiceAgent agent={agent} size={76} label={false} />
                  <span className="reader-cast-name">{names.join(', ')}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {/* a follow-up question: Orange Opal pops up; tap her to hear it */}
        {question && (
          <button type="button" className="reader-asker" onClick={playQuestion} aria-label={`Play question: ${question}`}>
            <p className={`reader-cast-bubble reader-ask-bubble${questionHint ? ' short' : ''}`}>
              <span className="reader-ask-long">I have a question!</span>
              <span className="reader-ask-short" aria-hidden="true">?</span>
            </p>
            <span className={`reader-cast-item${questionPlaying ? ' speaking talking' : ''}`}>
              <VoiceAgent agent={OPAL} size={76} label={false} />
            </span>
          </button>
        )}
        {turnWait && (
          <p className="text-secondary" role="status">
            Turn the page
          </p>
        )}
        {current && !turnWait && !finished && (
          <div className="reader-cue" role="status">
            {voiceOf(current) ? (
              <>
                {page.text[line + 1] && !voiceOf(page.text[line + 1]) && <p className="reader-cue-note">Your line is coming up.</p>}
                <progress ref={barRef} className="reader-tts" max={1} value={0} aria-label={`${current.Character} speaking`} />
                <button type="button" className="reader-redo" disabled={redoing} onClick={redoVoice}
                  title="Make this line's voice again (e.g. if it was silent)">{redoing ? 'Redoing…' : 'Redo voice'}</button>
              </>
            ) : (
              <div ref={meRef} className={`reader-me${cheer ? ' cheer' : ''}`}>
                <VoiceAgent agent={READER} size={76} label={false} />
                <MicWave track={mic} onQuiet={nudge} />
              </div>
            )}
          </div>
        )}
        {finished && <button type="button" className="btn btn-primary" onClick={leave}>Back to Library</button>}
      </div>
      {/* above the camera */}
      {pages && (
        <div className="reader-controls">
          <button type="button" aria-label="Previous page" disabled={index === 0} onClick={() => goPage(index - 1)}>{PrevPageIcon}</button>
          <button type="button" aria-label="Previous line" disabled={line === 0} onClick={prev}>{PrevIcon}</button>
          <button type="button" className="reader-play" aria-label={paused ? 'Play' : 'Pause'}
            onClick={() => setPaused(!paused)}>{paused ? PlayIcon : PauseIcon}</button>
          <button type="button" aria-label="Next line" disabled={turnWait || finished} onClick={skipLine}>{NextIcon}</button>
          <button type="button" aria-label="Next page" disabled={index === pages.length - 1} onClick={nextPage}>{NextPageIcon}</button>
        </div>
      )}

      {editing && <div className="reader-edit"><BookEditor id={id} index={index} onBack={closeEdit} /></div>}
      {confirm && pages && <PagePick id={id} pages={pages} guess={confirm.page} onPick={pick} />}
      {marking && <CropPhotos id={id} shots={[marking]} onDone={() => { setMarking(null); setPaused(false) }} />}
    </div>
  )
}
