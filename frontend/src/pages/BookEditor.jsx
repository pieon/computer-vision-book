import { useEffect, useRef, useState } from 'react'
import { bookOf, getBook, getJson, remove, request } from '../api.js'
import { PauseIcon, PlayIcon, RedoIcon } from '../components/icons.jsx'
import SwipeRow from '../components/SwipeRow.jsx'

const NEW = '\u0000new' // speaker <select> value for "+ New character…"
const lines = (page) => page.text.map(({ Character, Dialogue, Unsure }) => ({ Character, Dialogue, ...(Unsure && { Unsure }) }))

// Review the page's sounds: play, remove (never picked again), or another one for a sound
function PageSounds({ id, pageKey, page, onChange }) {
  const [playing, setPlaying] = useState(null) // previewing now
  const audio = useRef(null)
  useEffect(() => () => audio.current?.pause(), [])
  const sounds = page.sounds ?? { setting: null, lines: {} }
  const rows = [
    ...(sounds.setting ? [['setting', 'Background', sounds.setting]] : []),
    ...Object.entries(sounds.lines).map(([i, s]) => [i, `Line ${+i + 1}, on "${s.word}"`, s]),
  ]
  function stop() {
    audio.current?.pause()
    setPlaying(null)
  }
  // one preview at a time
  function toggle(sound) {
    if (playing === sound.id) return stop()
    stop()
    const a = new Audio(`/sounds/file/${sound.id}.mp3`)
    a.onended = () => setPlaying((p) => (p === sound.id ? null : p))
    audio.current = a
    setPlaying(sound.id)
    a.play().catch((e) => { console.log('[sfx] preview failed:', e); setPlaying(null) })
  }
  function drop(slot) {
    stop()
    remove(`/books/${id}/pages/${pageKey}/sounds/${slot}`)
      .catch((e) => window.alert(`Couldn't remove it: ${e.message}`))
      .then(() => getBook(id)).then((book) => book && onChange(book.Pages[pageKey].sounds))
  }
  // just this sound: another one for the same description
  const [redoing, setRedoing] = useState(null) // slot
  function redo(slot) {
    stop()
    setRedoing(slot)
    request(`/books/${id}/pages/${pageKey}/sounds/${slot}`, { method: 'POST' })
      .then(onChange)
      .catch((e) => window.alert(`Couldn't make another sound: ${e.message}`))
      .finally(() => setRedoing(null))
  }
  return (
    <section className="editor-sounds" aria-label="Sound effects">
      <h2 className="h5 mb-0">Sounds</h2>
      {rows.length === 0 && <p className="text-secondary">No sounds on this page.</p>}
      {rows.map(([slot, label, s]) => (
        <SwipeRow className="editor-sound" key={slot} label={`Remove ${label}`} onDelete={() => drop(slot)}>
          <div className="editor-sound-what">
            <strong>{label}</strong>: {s.keyword}
            <span className="text-secondary"> · {s.name} by {s.user}</span>
          </div>
          <button type="button" className="btn btn-sm btn-outline-light" aria-label={`${playing === s.id ? 'Pause' : 'Play'} ${label}`}
            onClick={() => toggle(s)}>{playing === s.id ? PauseIcon : PlayIcon}</button>
          <button type="button" className="btn btn-sm btn-outline-light" aria-label={`Another sound for ${label}`}
            title="Another sound for this one" disabled={redoing !== null} onClick={() => redo(slot)}>
            {redoing === slot ? <span className="spinner-border spinner-border-sm" aria-hidden="true" /> : RedoIcon}</button>
        </SwipeRow>
      ))}
    </section>
  )
}

// Label the page's mood: saved on pick; the model's pick shows until then. A label stays when the lines change.
function PageMood({ id, pageKey, page, onChange }) {
  const [moods, setMoods] = useState({}) // {name: description}
  const [busy, setBusy] = useState(false)
  useEffect(() => { getJson('/moods').then(setMoods).catch((e) => console.log('[mood] list failed:', e)) }, [])
  const mood = page.mood
  function pick(value) {
    setBusy(true)
    request(`/books/${id}/pages/${pageKey}/mood`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mood: value || null }),
    })
      .then(onChange)
      .catch((e) => window.alert(`Couldn't save the mood: ${e.message}`))
      .finally(() => setBusy(false))
  }
  return (
    <section className="editor-mood" aria-label="Page mood">
      <label className="h5 mb-0" htmlFor="page-mood">Mood</label>
      <select id="page-mood" className="form-select" value={mood?.choice ?? ''} disabled={busy} onChange={(e) => pick(e.target.value)}>
        <option value="">Not set</option>
        {Object.entries(moods).map(([name, about]) => <option key={name} value={name} title={about}>{about.split(':')[0]}</option>)}
      </select>
      <span className="text-secondary small">
        {!mood ? 'No mood yet' : mood.by === 'user' ? 'Labeled by you' : `Model's pick: ${(mood.top ?? [[mood.choice, mood.p]]).map(([m, p]) => p == null ? m : `${m} ${Math.round(p * 100)}%`).join(' · ')}${mood.why ? ` (${mood.why})` : ''}`}
      </span>
    </section>
  )
}

// Edit one page's lines: text, speaker, add / delete / reorder. Back saves first.
export default function BookEditor({ id, index, onBack }) {
  const [book, setBook] = useState(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState([]) // [{Character, Dialogue}]
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dragging, setDragging] = useState(null) // line being dragged, or null

  useEffect(() => {
    getBook(id)
      .then((book) => { setBook(book); setDraft(lines(Object.values(book.Pages)[index])) })
      .catch((e) => setError(e.message))
  }, [id, index])

  if (error) return <div className="container py-3"><div className="alert alert-danger">Couldn't load book: {error}</div>
    <button type="button" className="btn btn-outline-light" onClick={onBack}>Back</button></div>
  if (!book) return <div className="container py-3">Loading...</div>

  const pages = Object.entries(book.Pages) // [[key, page]]
  const [key, page] = pages[index]
  const speakers = [...new Set(['Narrator', 'Onomatopoeia', ...book.Characters.map((c) => c.Name), ...draft.map((l) => l.Character)])]

  function change(update) {
    setDraft(update)
    setDirty(true)
  }
  const setLine = (i, field, value) => change((d) => d.map((l, j) => (j === i ? { ...l, [field]: value } : l)))
  const move = (i, to) => change((d) => { const c = [...d]; c.splice(to, 0, ...c.splice(i, 1)); return c })

  // Drag a line by its grip (pointer events: iPad has no touch drag and drop); arrow keys move it one row
  function dragTo(e) {
    if (dragging === null) return
    const rows = [...e.currentTarget.closest('.editor').querySelectorAll('.editor-line')]
    const under = rows.findIndex((r) => e.clientY < r.getBoundingClientRect().bottom)
    const to = under < 0 ? rows.length - 1 : under
    if (to !== dragging) {
      move(dragging, to)
      setDragging(to)
    }
  }
  const stopDrag = () => setDragging(null)

  function pickSpeaker(i, value) {
    if (value !== NEW) return setLine(i, 'Character', value)
    const name = window.prompt('New character name (several speaking together: "Teacher, Principal and Mom")')?.trim()
    if (name) setLine(i, 'Character', name.slice(0, 150))
  }

  // Save if changed; false if it failed
  async function save() {
    if (!dirty) return true
    setSaving(true)
    try {
      const text = draft.filter((l) => l.Dialogue.trim()) // drop empty lines
      const saved = bookOf(await request(`/books/${id}/pages/${key}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      }))
      setBook(saved)
      setDraft(lines(saved.Pages[key]))
      setDirty(false)
      return true
    } catch (e) {
      window.alert(`Couldn't save this page: ${e.message}`)
      return false
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="container py-3 editor">
      <div className="editor-head mb-3">
        <button type="button" className="btn btn-lg btn-outline-light" disabled={saving}
          onClick={async () => { if (await save()) onBack() }}>{saving ? 'Saving...' : 'Back'}</button>
      </div>

      <img className="editor-photo" src={`/images/${id}/${page.img}`} alt={`${key} photo`} />

      {draft.length === 0 && <p className="text-secondary">No text on this page.</p>}
      {draft.map((l, i) => (
        <SwipeRow className={`editor-line${dragging === i ? ' dragging' : ''}`} key={i} label={`Delete line ${i + 1}`}
          onDelete={() => change((d) => d.filter((_, j) => j !== i))}>
          <div className="editor-grip" data-noswipe role="button" tabIndex={0} aria-label={`Move line ${i + 1}: drag, or use the arrow keys`}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(i) }}
            onPointerMove={dragTo} onPointerUp={stopDrag} onPointerCancel={stopDrag}
            onKeyDown={(e) => {
              const to = { ArrowUp: i - 1, ArrowDown: i + 1 }[e.key]
              if (to === undefined) return
              e.preventDefault()
              if (to >= 0 && to < draft.length) move(i, to)
            }}>⋮⋮</div>
          <select className={`form-select${l.Character === 'Unknown' ? ' editor-unknown' : ''}`} aria-label={`Line ${i + 1} speaker`} value={l.Character}
            onChange={(e) => pickSpeaker(i, e.target.value)}>
            {speakers.map((s) => <option key={s} value={s}>{s}</option>)}
            <option value={NEW}>+ New character…</option>
          </select>
          {/* Unsure: OCR guessed a word here; editing the text or "Looks right" clears it */}
          <textarea className={`form-control${l.Unsure ? ' editor-unsure' : ''}`} rows={2}
            aria-label={`Line ${i + 1} text${l.Unsure ? ', may be misread' : ''}`} value={l.Dialogue}
            onChange={(e) => change((d) => d.map((x, j) => (j === i ? { Character: x.Character, Dialogue: e.target.value } : x)))} />
          {/* the text is right as read: clear the flag without editing (saved with the page) */}
          {l.Unsure && (
            <button type="button" className="btn btn-sm btn-warning editor-confirm" data-noswipe aria-label={`Line ${i + 1} text is correct`}
              onClick={() => change((d) => d.map((x, j) => (j === i ? { Character: x.Character, Dialogue: x.Dialogue } : x)))}>Looks right</button>
          )}
        </SwipeRow>
      ))}
      <button type="button" className="btn btn-outline-light mt-2"
        onClick={() => change((d) => [...d, { Character: 'Narrator', Dialogue: '' }])}>+ Add line</button>

      <PageMood id={id} pageKey={key} page={page}
        onChange={(mood) => setBook((b) => ({ ...b, Pages: { ...b.Pages, [key]: { ...b.Pages[key], mood: mood ?? undefined } } }))} />

      <PageSounds id={id} pageKey={key} page={page}
        onChange={(sounds) => setBook((b) => ({ ...b, Pages: { ...b.Pages, [key]: { ...b.Pages[key], sounds } } }))} />
    </div>
  )
}
