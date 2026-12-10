import { useEffect, useRef, useState } from 'react'
import { getBook, ttsUrl } from '../api.js'
import Cropper from '../components/Cropper.jsx'
import { PersonSilhouette, PlayIcon } from '../components/icons.jsx'
import { narrator, play, unlock } from '../narrator.js'
import { unlockSounds } from '../sounds.js'
import { speakersOf } from '../speakers.js'
import { VoiceAgent, agentOf, agentStyle, mouthOpen, READER, VOICES } from '../components/VoiceAgent.jsx'

const DEFAULTS = { Narrator: 'Aoede' }
// Default voices: the Narrator's, then unused ones; extras start empty (the reader)
function autoCast(names) {
  const free = VOICES.map((v) => v.voice).filter((v) => !names.some((n) => DEFAULTS[n] === v))
  return Object.fromEntries(names.map((n) => [n, DEFAULTS[n] ?? free.shift() ?? '']))
}
const RING_AGENT = 80 // px, voice agents
const STEP = 116 // px per ring slot (and per swipe)

// Fly a copy of an agent between two elements
function fly(fromRect, toRect, agent) {
  if (!fromRect || !toRect || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve()
  const size = RING_AGENT
  const el = document.createElement('span')
  el.className = `cast-agent cast-agent-flying${agent === READER ? ' cast-agent-reader' : ''}`
  el.style.cssText = `${agentStyle(agent, size)};left:0;top:0`
  document.body.append(el)
  const at = (r) => `translate(${r.left + r.width / 2 - size / 2}px, ${r.top + r.height / 2 - size / 2}px)`
  return el.animate([{ transform: at(fromRect) }, { transform: at(toRect) }],
    { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished.finally(() => el.remove())
}

// Before reading: a voice for each character. Start hands { character: voice | '' } ('' = the reader).
export default function Cast({ id, onStart, onBack }) {
  const [boxes, setBoxes] = useState(null) // { character: voice | 'reader' | '' }
  const [firstImg, setFirstImg] = useState({}) // first page they speak on
  const [faces, setFaces] = useState({}) // cropped picture
  const [lineCount, setLineCount] = useState({}) // lines each character speaks
  const [pageImgs, setPageImgs] = useState([]) // for the cropper
  const [cropping, setCropping] = useState(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState(null) // { agent: voice key } | { row: character } | null
  const [hidden, setHidden] = useState(new Set()) // hidden while a copy flies there
  const [rot, setRot] = useState(0) // ring position in slots
  const [dragging, setDragging] = useState(false)
  const boxRefs = useRef({})
  const agentRefs = useRef({})
  const ringRef = useRef(null)
  const moved = useRef(false) // last pointer down was a swipe
  const [talking, setTalking] = useState(null) // voice whose preview is playing
  const castRef = useRef(null) // gets --open for the talking mouth

  useEffect(() => {
    getBook(id)
      .then(({ Characters, Pages }) => {
        const names = Characters.map((c) => c.Name)
        const first = {}, count = {}
        for (const p of Object.values(Pages)) for (const l of p.text) for (const who of speakersOf(l.Character, names)) {
          first[who] ??= p.img // a duet line counts for each of them
          count[who] = (count[who] ?? 0) + 1
        }
        setFirstImg(first)
        setLineCount(count)
        setPageImgs(Object.values(Pages).map((p) => p.img))
        setFaces(Object.fromEntries(Characters.filter((c) => c.img).map((c) => [c.Name, c.img])))
        // no row for Onomatopoeia (see start()) or a duet ("Bram and Papa" plays both their voices)
        setBoxes(autoCast(names.filter((n) => n !== 'Onomatopoeia' && speakersOf(n, names).length === 1)))
      })
      .catch((e) => setError(e.message))
  }, [id])

  const placed = new Set(Object.values(boxes ?? {}))
  const ring = [READER, ...VOICES.filter((v) => !placed.has(v.voice))]
  const n = ring.length
  useEffect(() => { setRot((r) => ((Math.round(r) % n) + n) % n) }, [n]) // agent count changed

  const hide = (key, on) => setHidden((h) => { const c = new Set(h); if (on) c.add(key); else c.delete(key); return c })
  const rectOf = (el) => el?.getBoundingClientRect()

  function preview(voice, name) {
    narrator.onended = narrator.onerror = () => setTalking(null)
    narrator.src = ttsUrl(`Hi, I'm ${name}.`, voice)
    setTalking(voice)
    play(narrator, 'preview')
  }
  // Move the talking mouth with the preview's progress
  useEffect(() => {
    if (!talking) return
    let frame
    const tick = () => {
      const { currentTime: t, duration: d } = narrator
      castRef.current?.style.setProperty('--open', mouthOpen(Number.isFinite(d) && d ? t / d : 0).toFixed(3))
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [talking])

  // Put agent `key` in `name`'s box, swapping out any voice there
  function place(name, key) {
    const old = boxes[name]
    setPicked(null)
    if (old === key) return
    const from = rectOf(agentRefs.current[key])
    const to = rectOf(boxRefs.current[name])
    const ringCenter = rectOf(ringRef.current?.querySelector('.cast-ring-center'))
    setBoxes((b) => ({ ...b, [name]: key }))
    hide(`box:${name}`, true)
    fly(from, to, agentOf(key)).then(() => hide(`box:${name}`, false))
    if (old && old !== READER.voice) {
      hide(`ring:${old}`, true)
      fly(to, ringCenter, agentOf(old)).then(() => hide(`ring:${old}`, false))
    }
  }

  // Empty a box; its voice flies back to the ring.
  function sendBack(name) {
    const old = boxes[name]
    const from = rectOf(boxRefs.current[name])
    const ringCenter = rectOf(ringRef.current?.querySelector('.cast-ring-center'))
    setBoxes((b) => ({ ...b, [name]: '' }))
    if (old === READER.voice) return
    hide(`ring:${old}`, true)
    fly(from, ringCenter, agentOf(old)).then(() => hide(`ring:${old}`, false))
  }

  function tapBox(name) {
    if (picked?.agent) return place(name, picked.agent)
    if (boxes[name]) return sendBack(name)
    setPicked(picked?.row === name ? null : { row: name })
  }

  function tapAgent(agent, d) {
    if (moved.current) return // end of a swipe
    setRot((r) => r + d) // bring it to the center
    if (picked?.row) return place(picked.row, agent.voice)
    if (picked?.agent === agent.voice) return setPicked(null)
    setPicked({ agent: agent.voice })
    if (agent !== READER) preview(agent.voice, agent.name)
  }

  // Swipe: drag the ring sideways; on release it snaps to the nearest slot.
  function onPointerDown(e) {
    const x0 = e.clientX
    const r0 = rot
    moved.current = false
    const move = (ev) => {
      const dx = ev.clientX - x0
      if (Math.abs(dx) > 6) { moved.current = true; setDragging(true) }
      if (moved.current) setRot(r0 - dx / STEP)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragging(false)
      setRot((r) => Math.round(r))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const start = () => {
    narrator.pause()
    unlock() // Safari plays narration only after a tap
    unlockSounds() // and sound effects
    const cast = Object.fromEntries(Object.entries(boxes).map(([name, v]) => [name, v === READER.voice ? '' : v]))
    onStart({ ...cast, Onomatopoeia: cast.Narrator }) // Onomatopoeia follows the Narrator
  }

  return (
    <div className="container py-3 cast" ref={castRef}>
      <div className="d-flex align-items-center gap-2 mb-3">
        <button type="button" className="btn btn-outline-light" onClick={onBack}>Back</button>
        <h1 className="h3 mb-0 me-auto">Who reads?</h1>
        <button type="button" className="btn btn-primary" disabled={!boxes} onClick={start}>Start</button>
      </div>
      {error && <div className="alert alert-danger">Couldn't load book: {error}</div>}
      {!error && !boxes && <p>Loading...</p>}

      {/* one card per character */}
      {boxes && <div className="cast-cards">{Object.entries(boxes).map(([name, key]) => {
        const agent = key && agentOf(key)
        const lines = lineCount[name] ?? 0
        const label = <span className="cast-name">{name}<small className="d-block opacity-75">{lines} line{lines === 1 ? '' : 's'}</small></span>
        return (
          <div className={`cast-card${picked?.row === name ? ' picked' : ''}`} key={name}>
            {name === 'Narrator' // no picture
              ? <span className="cast-face"><PersonSilhouette className="cast-page cast-silhouette" />{label}</span>
              : <button type="button" className="cast-face" onClick={() => setCropping(name)}
                aria-label={faces[name] ? `${name}'s picture. Tap to crop again` : `Crop a picture of ${name}`}>
                {faces[name] || firstImg[name]
                  ? <img className="cast-page" src={`/images/${id}/${faces[name] || firstImg[name]}`} alt="" loading="lazy" />
                  : <span className="cast-page" />}
                {label}
                <span className="cast-face-badge" aria-hidden="true">{faces[name] ? '✎' : '✂'}</span>
              </button>}
            {/* the whole side is the target */}
            <div className="cast-voice" onClick={() => tapBox(name)}>
              <button type="button" ref={(el) => { boxRefs.current[name] = el }} className={`cast-box${agent ? ' filled' : ''}${picked?.agent ? ' ready' : ''}${agent && key === talking ? ' talking' : ''}`}
                aria-label={agent ? `${name}: ${agent.name}. Tap to ${picked?.agent ? 'swap' : 'remove'}` : `${name}: empty (Reader). Tap to place a voice`}>
                {agent && !hidden.has(`box:${name}`) && <VoiceAgent agent={agent} size={RING_AGENT} label={false} />}
              </button>
              <span className="cast-box-name">{agent ? agent.name : 'Reader'}</span>
              <button type="button" className="cast-play" aria-label={`Hear ${name}'s voice`}
                style={{ visibility: agent && agent !== READER ? 'visible' : 'hidden' }}
                onClick={(e) => { e.stopPropagation(); preview(key, agent.name) }}>{PlayIcon}</button>
            </div>
          </div>
        )
      })}</div>}
      {boxes && <p className="cast-hint">Tap a voice, then a character's circle. Empty circles are read by you.</p>}

      {boxes && (
        <div className="cast-ring" ref={ringRef} onPointerDown={onPointerDown}>
          <button type="button" className="cast-ring-arrow left" aria-label="Previous voice" onClick={() => setRot((r) => r - 1)}>‹</button>
          <span className="cast-ring-center" aria-hidden="true" />
          {ring.map((agent, i) => {
            let d = (((i - rot) % n) + n) % n
            if (d > n / 2) d -= n
            const a = Math.min(Math.abs(d), 3)
            return (
              <button type="button" key={agent.voice} ref={(el) => { agentRefs.current[agent.voice] = el }}
                className={`cast-ring-item${picked?.agent === agent.voice ? ' picked' : ''}${dragging ? ' dragging' : ''}${agent.voice === talking ? ' talking' : ''}`}
                style={{ transform: `translateX(calc(-50% + ${d * STEP}px)) scale(${1 - a * 0.18})`, opacity: 1 - a * 0.28,
                  zIndex: 10 - Math.round(a), visibility: hidden.has(`ring:${agent.voice}`) || Math.abs(d) > 3 ? 'hidden' : 'visible' }}
                aria-pressed={picked?.agent === agent.voice} onClick={() => tapAgent(agent, d)}>
                <VoiceAgent agent={agent} size={RING_AGENT} />
              </button>
            )
          })}
          <button type="button" className="cast-ring-arrow right" aria-label="Next voice" onClick={() => setRot((r) => r + 1)}>›</button>
        </div>
      )}
      {cropping && (
        <Cropper id={id} name={cropping} pages={pageImgs} start={firstImg[cropping]}
          onCancel={() => setCropping(null)}
          onDone={(img) => { setFaces((f) => ({ ...f, [cropping]: img })); setCropping(null) }} />
      )}
    </div>
  )
}
