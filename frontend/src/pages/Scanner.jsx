import { useEffect, useRef, useState } from 'react'
import { remove, timing } from '../api.js'
import { CORNERS, CornerDots, cornersBand, withMargin } from '../CornerDots.jsx'
import { FULL, snap, startCamera } from '../camera.js'
import { cancel as cancelUploads, enqueue } from '../scanQueue.js'
import { watchFlip } from '../turn.js'

const NEXT_DELAY = 5 // seconds from Confirm to the cover photo, and from Next (the manual fallback) to a page photo
const AFTER_COVER_DELAY = 8 // Next on the cover: longer, to open the book to page 1
const FLIP_DELAY = 0 // seconds from a page flip the decision model confirmed to the photo: right away (the model answers ~1-2 s after the turn)
const RETAKE_DELAY = 3 // seconds from Rescan to the new photo
const STEPS = [ // what to show the camera, by page position
  'Close the book and show the front cover.',
  'Open to the first page where the story begins.',
  'Turn to the next page.',
]

// start: first page position (0 = new book). Front camera; page photos are cut to the marked corners.
// Each photo is taken on a countdown and held here until Next or Finish Scanning, so Rescan can drop it unsent.
// Pages: a page turn the decision model confirms sends the photo and takes the next one; Next does it by hand if a turn is missed.
export default function Scanner({ bookId, start = 0, onDone, onCancel }) {
  const videoRef = useRef(null)
  const [status, setStatus] = useState('Starting camera...')
  const [ready, setReady] = useState(false)
  const [taken, setTaken] = useState([]) // labels of photos sent
  const [pending, setPending] = useState(null) // { blob, url, n, label, corners }: the current page's photo, not sent yet
  const [countdown, setCountdown] = useState(null) // seconds to the next photo, or null
  const [strip, setStrip] = useState([]) // { n, label, thumb, state: 'sending' | 'done' | 'failed' }: sent photos, for the filmstrip
  const thumbs = useRef(new Set()) // thumbnail URLs to free on leaving
  const stripRef = useRef(null)
  const [ratio, setRatio] = useState(4 / 3)
  const [phase, setPhase] = useState('setup') // 'setup' | 'scan'
  const [corners, setCorners] = useState(CORNERS) // frame fractions
  const at = start + taken.length // the current page's position
  const label = at ? `Page ${at}` : 'Cover'
  // The cover is shot whole: the dots, marked on the open book, hide for it and come back for the pages
  const coverShot = phase === 'scan' && at === 0
  const cut = !coverShot // photo cut to the marked corners
  const marked = withMargin(corners) // the dots plus room around the book
  const band = cut ? cornersBand(marked) : FULL // rows the photo is cut to
  // corners in the cut photo, for /scan
  const inBand = cut ? marked.flatMap((c) => [c.x, (c.y - band.top) / (band.bottom - band.top || 1)]) : null
  // Start the camera; track the frame shape (it changes on rotation)
  useEffect(() => {
    const video = videoRef.current
    const onResize = () => {
      if (!video.videoWidth) return
      setRatio(video.videoWidth / video.videoHeight)
      setStatus(`Camera ready (${video.videoWidth}×${video.videoHeight})`)
    }
    video.addEventListener('resize', onResize)
    const stop = startCamera(
      video,
      { video: { facingMode: 'user', width: { ideal: 4032 }, height: { ideal: 3024 }, aspectRatio: { ideal: 4 / 3 } }, audio: false },
      () => {
        onResize()
        setReady(true)
      },
      (e) => setStatus(`Camera unavailable: ${e.name}`),
    )
    return () => {
      video.removeEventListener('resize', onResize)
      stop()
    }
  }, [])

  // Countdown, then the photo; it waits in `pending` for Next, Rescan or Finish Scanning
  useEffect(() => {
    if (countdown === null) return
    if (countdown > 0) {
      const tick = setTimeout(() => setCountdown(countdown - 1), 1000)
      return () => clearTimeout(tick)
    }
    setCountdown(null)
    // the photo and a small copy for the filmstrip, from the same frame (a full photo per thumbnail would eat the iPad's memory)
    const shot = {}
    const both = () => {
      if (!shot.photo || !shot.thumb) return
      thumbs.current.add(shot.thumb.url)
      setPending({ ...shot.photo, thumb: shot.thumb.url, n: at, label, corners: inBand })
    }
    snap(videoRef.current, (p) => { shot.photo = p; both() }, { band })
    snap(videoRef.current, (t) => { shot.thumb = t; both() }, { band, maxWidth: 240, quality: 0.7 })
  }, [countdown]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => thumbs.current.forEach((u) => URL.revokeObjectURL(u)), [])
  // keep the newest thumbnail in view
  useEffect(() => {
    const el = stripRef.current
    if (el) { el.scrollLeft = el.scrollWidth; el.scrollTop = el.scrollHeight }
  }, [strip.length, pending])

  // Send the held photo; uploads run in the background (scanQueue.js)
  function send() {
    if (!pending) return
    const { blob, url, thumb, n, label: name, corners: cut } = pending
    URL.revokeObjectURL(url)
    setPending(null)
    setTaken((list) => [...list, name])
    setStrip((list) => [...list, { n, label: name, thumb, state: 'sending' }])
    const sentAt0 = performance.now()
    enqueue(bookId, n, blob, (reply, err, sentAt) => {
      // queued = waiting for an upload slot
      if (reply) {
        console.log('[scan]', name, `-> ${reply.page} (${Math.round(blob.size / 1024)} KB) |`,
          timing({ queued: sentAt - sentAt0 }, reply.times, performance.now() - sentAt))
      } else console.log('[scan]', name, 'failed twice:', err)
      setStrip((list) => list.map((s) => (s.n === n ? { ...s, state: reply ? 'done' : 'failed' } : s)))
    }, cut)
  }
  // Next (the manual fallback): send this page; page 1 after AFTER_COVER_DELAY (opening the book isn't a turn), else NEXT_DELAY
  function next() {
    const cover = pending?.n === 0
    send()
    setCountdown(cover ? AFTER_COVER_DELAY : NEXT_DELAY)
  }

  // Page turns, watched while a page photo waits: a turn the decision model confirms does what Next does, after FLIP_DELAY.
  // The watcher restarts with each photo (a countdown stops it); the handler is read fresh (latest pending).
  const onFlip = useRef(null)
  useEffect(() => { onFlip.current = () => { send(); setCountdown(FLIP_DELAY) } })
  const watching = ready && countdown === null && pending?.n >= 1
  useEffect(() => {
    if (!watching) return
    let fired = false // several sheets can say page_turn: act once per photo
    const query = new URLSearchParams({ book: bookId, page: at, reading: `scan-${bookId}` }).toString()
    return watchFlip(videoRef.current, query, at, () => { if (!fired) { fired = true; onFlip.current() } })
  }, [watching]) // eslint-disable-line react-hooks/exhaustive-deps

  // Rescan: drop this page's photo unsent and take it again after RETAKE_DELAY
  function retake() {
    URL.revokeObjectURL(pending.url)
    URL.revokeObjectURL(pending.thumb)
    thumbs.current.delete(pending.thumb)
    setPending(null)
    setCountdown(RETAKE_DELAY)
  }
  function finish() {
    send()
    onDone() // processing carries on in the background
  }

  // Abort Scanning: leave now and delete a new book in the background; adding pages just stops
  function cancel() {
    const n = taken.length + (pending ? 1 : 0)
    if (start) {
      if (n && !window.confirm('Stop adding pages? Photos not uploaded yet are dropped; pages already saved stay in the book.')) return
      cancelUploads(bookId)
      return onCancel()
    }
    if (n && !window.confirm(`Discard this book and its ${n} scanned page${n === 1 ? '' : 's'}?`)) return
    cancelUploads(bookId)
    remove(`/books/${bookId}`).catch((e) => console.warn(`[scan] couldn't discard book ${bookId}:`, e)) // 404 counts as done
    onCancel()
  }

  const setup = phase === 'setup'
  const waiting = countdown !== null // a photo is coming: the buttons wait
  const step = start && !taken.length ? 'Open to the page you want to add.' : STEPS[Math.min(at, STEPS.length - 1)]
  const guide = setup ? 'Open the book and drag the four dots to its corners, then tap Confirm.'
    : waiting ? `${step} Photo in ${countdown || 'now'}…`
      : !pending ? step
        : !pending.n ? 'Tap Next or Rescan to take it again'
          : 'Turn the page — the photo is taken by itself. If it isn\'t, tap Next.'
  const shots = strip.length + (pending ? 1 : 0)
  const plural = (k) => `${k} page${k === 1 ? '' : 's'}`
  const done = start ? `${plural(shots)} added` : shots > 1 ? `Cover + ${plural(shots - 1)}` : 'Cover'

  return (
    <main className="scan" style={{ '--ratio': ratio }}>
      <header className="scan-head">
        <button type="button" className="scan-cancel scan-abort" onClick={cancel}>Abort Scanning</button>
        <h1>{start ? 'Adding pages' : 'Scanning'}</h1>
        <p className="scan-status">{status}</p>
        {!setup && <button type="button" className="scan-done scan-finish" disabled={waiting || taken.length + (pending ? 1 : 0) < (start ? 1 : 2)}
          onClick={finish}>Finish Scanning</button>}
      </header>

      <div className="scan-stage">
        <div className="scan-view">
          <video ref={videoRef} autoPlay playsInline muted />
          {/* darkened outside the corners */}
          {ready && !coverShot && <CornerDots corners={corners} setCorners={setCorners} fixed={!setup} />}
          {pending && <div className="scan-flash" key={pending.url} />}
          <section className="scan-guide" aria-live="polite" key={`${phase}${at}${!!pending}`} /* re-keyed to fade in */>
            <p className="scan-guide-text">{guide}</p>
          </section>
        </div>
      </div>

      {shots > 0 && (
        <section className="scan-progress" aria-label="Scanned so far">
          <p className="scan-strip-count">{done}</p>
          <ol className="scan-strip" ref={stripRef}>
            {strip.map((s) => <li key={s.n} className={s.state} title={s.state}><img src={s.thumb} alt="" /><span>{s.label}</span></li>)}
            {pending && <li className="pending" title="not sent yet"><img src={pending.thumb} alt="" /><span>{pending.label}</span></li>}
          </ol>
        </section>
      )}

      <div className="scan-controls">
        {setup
          ? <button type="button" className="scan-done scan-confirm" disabled={!ready} onClick={() => { setPhase('scan'); setCountdown(NEXT_DELAY) }}>Confirm</button>
          : <>
            <button type="button" className="scan-done scan-rescan" disabled={!pending || waiting} onClick={retake}>Rescan</button>
            <div />
            <button type="button" className="scan-done" disabled={!pending || waiting} onClick={next}>Next</button>
          </>}
      </div>

    </main>
  )
}
