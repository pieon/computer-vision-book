// The book reader's display pieces (pages/Book.jsx keeps the state and logic and passes it in).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PersonSilhouette, SettingsIcon } from './icons.jsx'
import { MicWave } from './MicWave.jsx'
import { VoiceAgent, READER } from './VoiceAgent.jsx'
import { playEffect } from '../sounds.js'
import { words } from '../reading.js'

// A line's text: the words at readAt (as words() counts them) marked as read, and the line's sound-effect word as a button that plays it
export function LineText({ text, readAt, sound }) {
  const esc = sound?.word?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hit = esc && new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'iu').exec(text) // whole words only: karaoke counts words
  const parts = hit ? [text.slice(0, hit.index), hit[0], text.slice(hit.index + hit[0].length)] : [text]
  let at = 0
  return parts.map((part, p) => {
    const spans = part.split(/(\s+)/).map((piece, k) => {
      const start = at
      at += words(piece).length
      const read = readAt.some((i) => i >= start && i < at)
      return <span key={k} className={read ? 'reader-said' : undefined}>{piece}</span>
    })
    return p === 1
      ? <button key={p} type="button" className="reader-sfx" title="Play the sound" onClick={() => playEffect(sound, `tapped "${hit[0]}"`)}>{spans}</button>
      : <span key={p}>{spans}</span>
  })
}

// Settings menu: camera view, page picture, sound modes (sounds.js)
export function ReaderSettings({ showCam, onShowCam, pageView, onPageView, modes, onModes }) {
  return (
    <details className="reader-settings">
      <summary aria-label="Settings" title="Settings">{SettingsIcon}</summary>
      <div className="reader-settings-menu">
        <div className="form-check form-switch">
          <input className="form-check-input" type="checkbox" role="switch" id="show-cam"
            checked={showCam} onChange={(e) => onShowCam(e.target.checked)} />
          <label className="form-check-label" htmlFor="show-cam">Camera view</label>
        </div>
        <fieldset>
          <legend>Page picture</legend>
          {[['stage', 'Background'], ['thumb', 'Corner thumbnail']].map(([v, label]) => (
            <label className="form-check" key={v}><input className="form-check-input" type="radio" name="page-view"
              checked={pageView === v} onChange={() => onPageView(v)} /> {label}</label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Sounds</legend>
          <label className="form-check"><input className="form-check-input" type="checkbox" checked={modes.setting}
            onChange={(e) => onModes({ ...modes, setting: e.target.checked })} /> Page background</label>
          <label className="form-check"><input className="form-check-input" type="checkbox" checked={modes.music}
            onChange={(e) => onModes({ ...modes, music: e.target.checked })} /> Music (page mood)</label>
          <fieldset>
            <legend>Line effects</legend>
            {[['off', 'Off'], ['pause', 'At the next pause'], ['end', 'After the sentence']].map(([v, label]) => (
              <label className="form-check" key={v}><input className="form-check-input" type="radio" name="sfx-effects"
                checked={modes.effects === v} onChange={() => onModes({ ...modes, effects: v })} /> {label}</label>
            ))}
          </fieldset>
        </fieldset>
      </div>
    </details>
  )
}

// The page's lines as cards; `line` is current while `active`; the reader's current line shows karaoke
export function ReaderText({ lines, line, active, readAt, sounds, voiceOf, lineRef }) {
  if (!lines.length) return <p className="text-secondary">(No text on this page)</p>
  return lines.map((l, i) => (
    <div key={i} ref={i === line ? lineRef : null}
      className={`reader-line${voiceOf(l) ? ' reader-narrator' : ''}${i === line && active ? ' reader-current' : ''}`}>
      <span className="reader-speaker">{l.Character}</span>
      <p><LineText text={l.Dialogue} readAt={i === line && !voiceOf(l) ? readAt : []} sound={sounds?.lines?.[i]} /></p>
    </div>
  ))
}

// The follow-up questions: stays on the one shown while new ones come; arrows step through them; X closes it
export function QuestionCard({ questions, onClose }) {
  const [at, setAt] = useState(0)
  const n = questions.length
  return (
    <div className="reader-question">
      <div className="reader-question-head">
        <span>Ask your child</span>
        <button type="button" className="reader-question-close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      {questions[at]}
      {n > 1 && (
        <div className="reader-question-nav">
          <button type="button" aria-label="Previous question" disabled={at === 0} onClick={() => setAt(at - 1)}>←</button>
          <span>{at + 1}/{n}</span>
          <button type="button" aria-label="Next question" disabled={at === n - 1} onClick={() => setAt(at + 1)}>→</button>
        </div>
      )}
    </div>
  )
}

const FADE_MS = 300 // matches cast-out in index.css

// Character row: the voiced characters on this page (`present`), picture or silhouette; they fade in, leavers fade out, speakers grow
export function ReaderCast({ id, characters, present, askBook, speaking }) {
  const key = characters.filter((c) => present.has(c.name)).map((c) => c.name).join('|')
  const [leaving, setLeaving] = useState(new Set())
  const [was, setWas] = useState(key)
  if (key !== was) { // set during render, so no frame ever shows the leavers gone before they fade
    const now = key.split('|')
    setLeaving(new Set(was.split('|').filter((n) => n && !now.includes(n))))
    setWas(key)
  }
  useEffect(() => {
    if (!leaving.size) return
    const t = setTimeout(() => setLeaving(new Set()), FADE_MS)
    return () => clearTimeout(t)
  }, [leaving])
  // FLIP: when someone arrives or leaves, the others slide from where they were to their new place
  const row = useRef(null)
  const spots = useRef({})
  useLayoutEffect(() => {
    const next = {}
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const el of row.current.children) {
      const name = el.dataset.name
      const [x, y] = [el.offsetLeft, el.offsetTop] // offsets ignore transforms, so a running slide or the speaker's scale don't count
      next[name] = [x, y]
      const old = spots.current[name]
      if (!still && old && (old[0] !== x || old[1] !== y)) {
        el.animate([{ translate: `${old[0] - x}px ${old[1] - y}px` }, { translate: '0 0' }], { duration: 350, easing: 'ease-in-out' })
      }
    }
    spots.current = next
  })
  return (
    <div className="reader-cast-wrap">
      <p className={`reader-cast-bubble reader-book-bubble${askBook ? ' shown' : ''}`} role="status" aria-hidden={!askBook}>
        Can you bring the book closer?
      </p>
      <div className="reader-cast" ref={row}>
        {characters.filter((c) => present.has(c.name) || leaving.has(c.name)).map(({ name, img }) => (
          <div key={name} data-name={name} className={`reader-cast-item${present.has(name) ? '' : ' leaving'}${speaking.includes(name) ? ' speaking' : ''}`}>
            {img ? <img className="reader-cast-face" src={`/images/${id}/${img}`} alt="" />
              : <PersonSilhouette className="reader-cast-face reader-cast-silhouette" />}
            <span className="reader-cast-name">{name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// Line cue: a voiced line's progress bar and Redo voice, or the reader's orb and waveform
export function ReaderCue({ current, voiced, readerNext, barRef, redoing, onRedo, meRef, cheer, mic, onQuiet }) {
  return (
    <div className="reader-cue" role="status">
      {voiced ? (
        <>
          {readerNext && <p className="reader-cue-note">Your line is coming up.</p>}
          <progress ref={barRef} className="reader-tts" max={1} value={0} aria-label={`${current.Character} speaking`} />
          <button type="button" className="reader-redo" disabled={redoing} onClick={onRedo}
            title="Make this line's voice again (e.g. if it was silent)">{redoing ? 'Redoing…' : 'Redo voice'}</button>
        </>
      ) : (
        <div ref={meRef} className={`reader-me${cheer ? ' cheer' : ''}`}>
          <VoiceAgent agent={READER} size={76} label={false} />
          <MicWave track={mic} onQuiet={onQuiet} />
        </div>
      )}
    </div>
  )
}
