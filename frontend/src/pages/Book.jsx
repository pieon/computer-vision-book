import { useEffect, useRef, useState } from 'react'
import { getBook, getJson, remove, request, ttsUrl } from '../api.js'
import { snap, startCamera } from '../camera.js'
import { NextIcon, NextPageIcon, PauseIcon, PlayIcon, PrevIcon, PrevPageIcon, SettingsIcon } from '../components/icons.jsx'
import { narrator, play } from '../narrator.js'
import { duck, loadModes, playEffect, preload, saveModes, setLoop, stopAll } from '../sounds.js'
import BookEditor from './BookEditor.jsx'
import PagePick from './PagePick.jsx'
import CropPhotos from './CropPhotos.jsx'
import { isRead, readWords, sameWord, soundRead, talkIn, variants, words } from '../reading.js'
import { ORB_SURE } from '../fallback.js'
import { watchTurn } from '../turn.js'
import { VoiceAgent, agentOf, mouthOpen } from '../components/VoiceAgent.jsx'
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
    console.log('[stt]', final ? 'final:' : 'interim:', transcript)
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

// Unsure ORB replies in a row (~3 s) before asking to see the book
const SHOW_BOOK_AFTER = 6
const NEXT_SHOT_MS = 1000 // Next page photo delay, so the hand is gone

const constraints = { video: { facingMode: 'user', width: { ideal: 4032 }, height: { ideal: 3024 } }, audio: { echoCancellation: true, noiseSuppression: true } }
// startPage: the page to open on (from Home)
export default function Book({ id, cast, onBack, startPage = 0 }) {
  const voiceOf = (l) => cast[l?.Character] || ''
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
    if (!final || pausedRef.current) return
    if (!tracking.current && pageDone.current) { // page done: speech is talk
      const said = words(text)
      console.log('[track] page done | talk:', text)
      if (said.length >= 2) askQuestion({ ...pageDone.current, unmatched: said.join(' ') })
      return
    }
    if (!tracking.current) {
      if (gap.current) held.current += ` ${text}`
      return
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
    if (extra.length) askQuestion({ line, pageText, img, unmatched: extra.join(' ') })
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
    tracking.current = null
    gap.current = true
    setCheer(true)
    setTimeout(() => { setCheer(false); lineDoneRef.current(jumpTo) }, 700)
  }

  // Follow-up question, in the background
  const asking = useRef(false)
  function askQuestion({ line, pageText, img, unmatched }) {
    if (asking.current) return console.log('[question] skipped, one is already on its way:', unmatched)
    asking.current = true
    const forPage = pageId.current
    request('/question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_text: pageText, line, book: id, page_img: img, unmatched, asked: asked.current, reading: reading.current }),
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
      (s) => { setCamStatus(''); setMic(s.getAudioTracks()[0]); stopListening = listen(s.getAudioTracks()[0], reading.current, id, onText) },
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
  const speaking = !turnWait && !finished ? voiceOf(current) : ''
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
    narrator.onended = narrator.onerror = null
    narrator.pause()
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
    setPaused(true)
    const video = videoRef.current
    setTimeout(() => {
      if (video?.videoWidth && video.srcObject?.active) snap(video, (s) => setMarking({ ...s, page: p }))
      else setPaused(false)
    }, NEXT_SHOT_MS)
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
          sound: current.Character === 'Onomatopoeia', // read loosely: see soundRead
          // ponytail: look-ahead only to 4+ word lines, so a short "he said." can't jump by accident
          ahead: upcoming.slice(0, 2)
            .filter(({ l }) => words(l.Dialogue).length >= 4).map(({ at, l }) => ({ at, variants: variants(l.Dialogue) })),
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
  useEffect(() => { setLoop(modes.setting && !paused && !confirm && !marking && !turnWait && !finished ? sounds?.setting ?? null : null) }, [modes.setting, paused, confirm, marking, turnWait, finished, sounds])
  useEffect(() => { duck(!!current && !voiceOf(current) && !turnWait && !finished) }, [current, turnWait, finished]) // eslint-disable-line react-hooks/exhaustive-deps
  const wordSound = useRef(null) // pending word-timed effect
  useEffect(() => {
    const sound = sounds?.lines?.[line]
    wordSound.current = null
    if (!sound || !current || pausedRef.current) return
    if (modes.effects === 'line') return playEffect(sound, 'line start')
    if (modes.effects !== 'word') return
    const word = words(sound.word)[0]
    const all = words(current.Dialogue)
    wordSound.current = { sound, word, narrated: !!voiceOf(current), at: Math.max(0, all.indexOf(word)) / all.length }
  }, [current]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (finished && modes.cues) playEffect(cuesRef.current.end, 'cue: book finished') }, [finished]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (askBook && modes.cues) playEffect(cuesRef.current.ask, 'cue: see the book') }, [askBook]) // eslint-disable-line react-hooks/exhaustive-deps

  // Tap the question to hear it
  const questionAudio = useRef(null)
  useEffect(() => {
    if (!question) return
    questionAudio.current = new Audio(ttsUrl(question, cast.Narrator || 'Aoede'))
    return () => questionAudio.current.pause()
  }, [question])
  function playQuestion() {
    const audio = questionAudio.current
    audio.currentTime = 0
    play(audio)
  }

  // Generate the next page's narration while this page is read
  useEffect(() => {
    for (const l of pages?.[index + 1]?.text ?? []) {
      if (!voiceOf(l)) continue
      fetch(ttsUrl(l.Dialogue, voiceOf(l))).catch((e) => console.log('[tts] prefetch failed:', e))
    }
  }, [index, pages])

  // Read voiced lines aloud, then move on
  useEffect(() => {
    if (!voiceOf(current)) return
    narrator.src = ttsUrl(current.Dialogue, voiceOf(current))
    narrator.onended = narrator.onerror = () => lineDoneRef.current()
    if (!pausedRef.current) play(narrator)
    return () => {
      narrator.onended = narrator.onerror = null
      narrator.pause()
    }
  }, [current])

  // Redo voice: drop this line's saved clip, then play a newly made one (r: so the audio element fetches again)
  const [redoing, setRedoing] = useState(false)
  async function redoVoice() {
    const url = ttsUrl(current.Dialogue, voiceOf(current))
    setRedoing(true)
    narrator.pause()
    try {
      await remove(url)
      narrator.src = `${url}&r=${Date.now()}`
      if (!pausedRef.current) play(narrator)
    } catch (e) {
      console.log('[tts] redo failed:', e)
    } finally {
      setRedoing(false)
    }
  }

  // Voiced line's progress bar, set each frame without a re-render
  const barRef = useRef(null)
  const castRef = useRef(null) // voice row: gets --open for the speaking mouth
  useEffect(() => {
    if (!voiceOf(current)) return
    let frame
    const tick = () => {
      const { currentTime: t, duration: d, ended } = narrator
      const p = ended || !Number.isFinite(d) || !d ? 0 : t / d
      if (barRef.current) barRef.current.value = p
      castRef.current?.style.setProperty('--open', mouthOpen(p).toFixed(3))
      const ws = wordSound.current
      if (ws?.narrated && Number.isFinite(d) && d && t / d >= ws.at) {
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
    if (!voiceOf(current)) return
    if (paused) narrator.pause()
    else if (!narrator.ended) play(narrator)
  }, [paused]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { lineRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [current, showText])

  return (
    <div className="reader">
      <div className="reader-head">
        <button type="button" className="btn btn-outline-light" onClick={leave}>To Library</button>
        <h1 className="h3 mb-0">Page {index + 1}</h1>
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
                <legend>Sounds</legend>
                <label className="form-check"><input className="form-check-input" type="checkbox" checked={modes.setting}
                  onChange={(e) => setModes({ ...modes, setting: e.target.checked })} /> Page background</label>
                <fieldset>
                  <legend>Line effects</legend>
                  {[['off', 'Off'], ['line', 'When the line starts'], ['word', 'On the word']].map(([v, label]) => (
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
          {question && (
            <button type="button" className="reader-line reader-current reader-question" onClick={playQuestion}
              aria-label={`Play question: ${question}`}>
              <span className="reader-speaker">Question</span>
              <p>{question}</p>
            </button>
          )}
        </div>
      )}
      {/* line cue */}
      <div className="reader-stage">
        {agents.length > 0 && (
          <div className="reader-cast-wrap">
            {askBook && <p className="reader-cast-bubble" role="status">We want to see the book too!</p>}
            <div ref={castRef} className={`reader-cast${askBook ? ' looking' : ''}${cheer ? ' cheer' : ''}`}>
              {agents.map(({ voice, agent, names }) => (
                <div key={voice} className={`reader-cast-item${speaking === voice ? ` speaking${paused ? '' : ' talking'}` : ''}${handFrom === voice ? ' handing' : ''}`}>
                  <VoiceAgent agent={agent} size={76} label={false} />
                  <span className="reader-cast-name">{names.join(', ')}</span>
                </div>
              ))}
            </div>
          </div>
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
                {/* next line is the reader's */}
                {page.text[line + 1] && !voiceOf(page.text[line + 1]) && <p className="reader-cue-note">Your line is coming up.</p>}
                <progress ref={barRef} className="reader-tts" max={1} value={0} aria-label={`${current.Character} speaking`} />
                <button type="button" className="reader-redo" disabled={redoing} onClick={redoVoice}
                  title="Make this line's voice again (e.g. if it was silent)">{redoing ? 'Redoing…' : 'Redo voice'}</button>
              </>
            ) : (
              <MicWave track={mic} className={cheer ? 'cheer' : ''} />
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

      <div className={`reader-cam${showCam ? '' : ' hidden'}`} aria-hidden={!showCam}>
        <video ref={videoRef} autoPlay playsInline muted />
        {camStatus && <span>{camStatus}</span>}
      </div>

      {editing && <div className="reader-edit"><BookEditor id={id} index={index} onBack={closeEdit} /></div>}
      {confirm && pages && <PagePick id={id} pages={pages} guess={confirm.page} onPick={pick} />}
      {marking && <CropPhotos id={id} shots={[marking]} onDone={() => { setMarking(null); setPaused(false) }} />}
    </div>
  )
}
