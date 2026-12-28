import { useEffect, useRef, useState } from 'react'
import { getBook, getJson, getReader, remove, request, ttsUrl } from '../api.js'
import { startCamera } from '../camera.js'
import { LineDownIcon, LineUpIcon, NextPageIcon, PauseIcon, PlayIcon, PrevPageIcon } from '../components/icons.jsx'
import { narrator, play, singers } from '../narrator.js'
import { speakersOf } from '../speakers.js'
import { ding, loadModes, musicFor, playEffect, preload, saveModes, setLoop, setLoopLevel, setMusic, setVoiceDuck, stopAll, TURN_EFFECT } from '../sounds.js'
import BookEditor from './BookEditor.jsx'
import PagePick from './PagePick.jsx'
import { backToBack, isRead, readWords, sameWord, splitAtPause, talkIn, variants, words } from '../reading.js'
import { ORB_SURE } from '../fallback.js'
import { peekTurn, watchTurn } from '../turn.js'
import { agentOf } from '../components/VoiceAgent.jsx'
import { QuestionCard, ReaderCast, ReaderCue, ReaderSettings, ReaderText } from '../components/ReaderParts.jsx'
import { listen } from '../stt.js'


// Unsure ORB replies in a row (~6 s) before asking to bring the book closer
const SHOW_BOOK_AFTER = 12
const SOUNDS_CHECK_MS = 5000 // sounds still being made: check this often,
const SOUNDS_WAIT_MS = 5 * 60 * 1000 // for at most this long
const TURN_PAUSE_MS = 250 // after the page-flip cue ends, wait this long before the first spoken line (tune by ear)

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
  const [askBook, setAskBook] = useState(false)
  const [questions, setQuestions] = useState([]) // this page's questions, shown as they come (not spoken); the X closes them all
  const [mic, setMic] = useState(null) // mic track, for the reader's waveform
  const [cheer, setCheer] = useState(false) // reader waveform bounces after a read line
  const [showText, setShowText] = useState(false)
  const [readAt, setReadAt] = useState([]) // karaoke: positions of the current line's words read
  const [showCam, setShowCam] = useState(true) // camera view; the camera keeps running for page turns either way
  const [pageView, setPageView] = useState('thumb') // page photo: 'thumb' (in the header, by the camera view) | 'stage' (background)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  useEffect(() => { pausedRef.current = paused }, [paused])
  const reading = useRef(`${getReader()}_${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}_${id}`)

  // Track the reading progress.
  function onText(text, final) {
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
    lineRead(jump?.at, !result.read, jump?.sound)
  }

  // The tracked line is read (or line `jumpTo` was read instead): cheer, then the next line.
  // A jump plays the effect of the line read (`jumpSound`), not the skipped one's.
  function lineRead(jumpTo, jumped = false, jumpSound = null) {
    if (jumped) endSound.current = ['pause', 'end'].includes(modesRef.current.effects) ? jumpSound ?? null : null
    playEnd(jumped ? `line ${jumpTo + 1} read (jumped)` : 'line read')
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
        setQuestions((qs) => [...qs, q])
      })
      .catch((e) => console.log('[question] failed:', e))
      .finally(() => { asking.current = false })
  }

  const [musicSet, setMusicSet] = useState(null) // the book's mood music set, e.g. 'V2' (Book.Music)
  const [faces, setFaces] = useState({}) // character name -> picture cropped on the Cast page
  const load = () => getBook(id)
    .then((book) => {
      setMusicSet(book.Music ?? null)
      setFaces(Object.fromEntries((book.Characters ?? []).filter((c) => c.img).map((c) => [c.Name, c.img])))
      return Object.entries(book.Pages).map(([key, p]) => ({ ...p, key }))
    })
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
  // Character row: each character an agent voices, with their picture
  const characters = Object.entries(cast)
    .filter(([name, voice]) => voice && name !== 'Onomatopoeia' && agentOf(voice))
    .map(([name]) => ({ name, img: faces[name] }))
  // who has a line on this page: only they show in the row
  const present = new Set((page?.text ?? []).flatMap((l) => speakersOf(l.Character ?? '', Object.keys(cast))))
  // the characters speaking this line (both of a duet); none on the reader's lines
  const speaking = current && voiceOf(current) && !turnWait && !finished ? speakersOf(current.Character, Object.keys(cast)) : []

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

  // Decision-model turn: pause, ask which page (PagePick), then resume there.
  // No new photo is saved, so each page keeps one ORB fingerprint.
  // Peek turn (ORB saw another page mid-reading, `ask`): the same picker, asking first; "No" keeps reading.
  const [confirm, setConfirm] = useState(null) // { page, ask } while PagePick is open
  const declined = useRef(new Set()) // pages the reader said "No" to on this page
  function decisionTurn(p) {
    setPaused(true)
    setConfirm({ page: p })
  }
  function pick(i) {
    if (!confirm?.ask) goPage(i)
    else if (i !== index) turnTo(i)
    setConfirm(null)
    setPaused(false)
  }
  function stay() {
    declined.current.add(confirm.page)
    setConfirm(null)
    setPaused(false)
  }
  // A camera-seen turn: the new page, its first line after the flip cue and the pause (see afterEffect)
  function turnTo(p) {
    setIndex(p)
    setLine(0)
    afterEffect.current = playEffect(cuesRef.current.turn, 'cue: page turned', TURN_EFFECT)
      .then(() => new Promise((done) => setTimeout(done, TURN_PAUSE_MS)))
  }
  // Next page button: no PagePick
  const nextPage = () => goPage(index + 1)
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
          // the next 2 lines, any length, back to back (no other character's line between): reading one skips ahead to it
          ahead: backToBack(page.text, line, (l) => !!voiceOf(l)).slice(0, 2)
            .map((at) => ({ at, variants: variants(page.text[at].Dialogue), sound: page.sounds?.lines?.[at] })),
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
    declined.current = new Set()
    setQuestions([])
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
      turnTo(p)
      if (by === 'decision') decisionTurn(p)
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

  // While lines are read, and while waiting for the turn: every 2 s, does the book show another page (any, back or ahead)?
  // The next page mid-reading: they turned and tracking missed it, so move there silently. Any other page: ask
  // (PagePick with "No, keep reading"). While waiting for the turn, the next page is left to the turn watcher above.
  useEffect(() => {
    if (camStatus || !pages || paused || finished) return
    const query = new URLSearchParams({ book: id, page: index, reading: reading.current }).toString()
    return peekTurn(videoRef.current, query, index, (p) => {
      if (turnWait && p === index + 1) return // the next page: the turn watcher turns it, with the cue
      if (p === index + 1) {
        console.log('[peek] on the next page: moving there silently')
        return goPage(p) // no flip cue, no pause
      }
      if (declined.current.has(p)) return
      setPaused(true) // stops the voice, speech matching, the turn watcher and this check
      setConfirm({ page: p, ask: true })
    })
  }, [camStatus, pages, paused, turnWait, finished, index, id])

  // Sound effects, in the modes picked in the Sounds menu (sounds.js)
  const [modes, setModes] = useState(loadModes)
  const modesRef = useRef(modes)
  useEffect(() => { modesRef.current = modes; saveModes(modes) }, [modes])
  const cuesRef = useRef({})
  // cues (turn, end, see the book): always on
  useEffect(() => { getJson('/sounds/cues').then((c) => { cuesRef.current = c }).catch((e) => console.log('[sfx] cues failed:', e)) }, [])
  useEffect(() => stopAll, []) // leaving stops everything
  const sounds = page?.sounds
  // preload this page's and the next page's sounds
  const nextSounds = pages?.[index + 1]?.sounds
  useEffect(() => {
    preload([sounds, nextSounds].flatMap((s) => [s?.setting, ...Object.values(s?.lines ?? {})]))
  }, [sounds, nextSounds])
  // keeps playing while waiting for the page turn: image-only pages wait from the start
  useEffect(() => { setLoop(modes.setting && !paused && !confirm && !finished ? sounds?.setting ?? null : null) }, [modes.setting, paused, confirm, finished, sounds])
  // Mood music: the page's main mood (mood.choice); one track runs on across pages of the same mood
  const mood = page && (page.mood?.choice ?? 'neutral')
  const nextMood = pages?.[index + 1]?.mood?.choice
  useEffect(() => { if (modes.music) preload([musicFor(nextMood, musicSet)]) }, [modes.music, nextMood, musicSet])
  useEffect(() => { setMusic(modes.music && mood && !paused && !confirm && !finished ? musicFor(mood, musicSet) : null) }, [modes.music, mood, musicSet, paused, confirm, finished])
  // background level: eased down once the page is read (image-only pages wait for the turn from the start: full there)
  useEffect(() => { setLoopLevel(turnWait && page?.text.length ? 'turning' : 'full') }, [turnWait]) // eslint-disable-line react-hooks/exhaustive-deps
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
    endSound.current = null
    if (!sound || !current || pausedRef.current) return
    if ((modes.effects === 'pause' || modes.effects === 'end') && !voiceOf(current)) endSound.current = sound // narrated: see the narration effect
  }, [current]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (finished) playEffect(cuesRef.current.end, 'cue: book finished') }, [finished])
  const picking = !!confirm
  useEffect(() => { if (picking) ding() }, [picking]) // the page picker opened: a soft ding to look up
  useEffect(() => { if (askBook) playEffect(cuesRef.current.ask, 'cue: see the book') }, [askBook])

  // Music and background dip while a line is spoken (an AI voice, or the reader's whole turn)
  useEffect(() => { setVoiceDuck(!!current && !turnWait && !finished) }, [current, turnWait, finished])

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
          <ReaderSettings showCam={showCam} onShowCam={setShowCam} pageView={pageView} onPageView={setPageView}
            modes={modes} onModes={setModes} />
        </div>
      </div>

      {error && <div className="alert alert-danger">Couldn't load book: {error}</div>}
      {!error && !pages && <p>Loading...</p>}
      {page && (
        <div className="reader-text">
          {showText && <ReaderText lines={page.text} line={line} active={!turnWait && !finished} readAt={readAt}
            sounds={sounds} voiceOf={voiceOf} lineRef={lineRef} />}
        </div>
      )}
      <div className="reader-stage" style={pageView === 'stage' ? pagePic : undefined}>
        {/* page thumbnail (Settings) and camera view: bottom corners of the stage */}
        <div className="reader-previews">
          {pagePic && pageView === 'thumb' && <div className="reader-thumb" style={pagePic} aria-hidden="true" />}
          <div className={`reader-cam${showCam ? '' : ' hidden'}`} aria-hidden={!showCam}>
            <video ref={videoRef} autoPlay playsInline muted />
            {camStatus && <span>{camStatus}</span>}
          </div>
        </div>
        {questions.length > 0 && <QuestionCard questions={questions} onClose={() => setQuestions([])} />}
        {characters.length > 0 && <ReaderCast id={id} characters={characters} present={present} askBook={askBook} speaking={speaking} />}
        {turnWait && (
          <p className="text-secondary reader-turn-hint" role="status">
            Turn the page
          </p>
        )}
        {current && !turnWait && !finished && (
          <ReaderCue current={current} voiced={!!voiceOf(current)} readerNext={!!page.text[line + 1] && !voiceOf(page.text[line + 1])}
            barRef={barRef} redoing={redoing} onRedo={redoVoice} meRef={meRef} cheer={cheer} mic={mic} onQuiet={nudge} />
        )}
        {finished && <button type="button" className="btn btn-primary" onClick={leave}>Back to Library</button>}
      </div>
      {pages && (
        <div className="reader-controls">
          <button type="button" aria-label="Previous page" disabled={index === 0} onClick={() => goPage(index - 1)}>{PrevPageIcon}</button>
          {/* lines: up and down, like the text */}
          <div className="reader-lines" role="group" aria-label="Line">
            <button type="button" aria-label="Previous line" disabled={line === 0} onClick={prev}>{LineUpIcon}</button>
            <button type="button" aria-label="Next line" disabled={turnWait || finished} onClick={skipLine}>{LineDownIcon}</button>
          </div>
          <button type="button" className="reader-play" aria-label={paused ? 'Play' : 'Pause'}
            onClick={() => setPaused(!paused)}>{paused ? PlayIcon : PauseIcon}</button>
          {/* the main button: biggest and in the accent color */}
          <button type="button" className="reader-next" aria-label="Next page" disabled={index === pages.length - 1} onClick={nextPage}>
            {NextPageIcon}<span>Next page</span>
          </button>
        </div>
      )}

      {editing && <div className="reader-edit"><BookEditor id={id} index={index} onBack={closeEdit} /></div>}
      {confirm && pages && <PagePick id={id} pages={pages} guess={confirm.page} onPick={pick}
        title={confirm.ask ? 'Did you turn to another page?' : undefined} onStay={confirm.ask ? stay : undefined} />}
    </div>
  )
}
