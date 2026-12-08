import { useEffect, useRef, useState } from 'react'
import { TrashIcon } from './icons.jsx'

const SWIPE = 72 // px the row slides left to show its delete button (matches .swipe-row-delete width)

// A row that slides left to show a delete button, like mail apps. Tapping the row or anywhere else closes it.
// Swipes don't start on [data-noswipe] (e.g. a drag grip), nor, with a mouse, in text fields (that selects text).
export default function SwipeRow({ label, onDelete, className = '', children }) {
  const [open, setOpen] = useState(false)
  const row = useRef(null)
  const swipe = useRef(null) // {x, y, dx} while swiping

  useEffect(() => {
    if (!open) return
    const close = (e) => { if (!row.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  function start(e) {
    if (e.target.closest('[data-noswipe]') || (e.pointerType === 'mouse' && e.target.closest('textarea, select, input'))) return
    swipe.current = { x: e.clientX, y: e.clientY, dx: null }
  }
  function move(e) {
    const s = swipe.current
    if (!s) return
    const dx = e.clientX - s.x, dy = e.clientY - s.y
    if (s.dx === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      if (Math.abs(dy) > Math.abs(dx)) { swipe.current = null; return } // vertical: let it scroll
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    s.dx = Math.min(0, Math.max(-SWIPE, dx - (open ? SWIPE : 0)))
    e.currentTarget.style.transform = `translateX(${s.dx}px)`
    e.currentTarget.style.transition = 'none'
  }
  function end(e) {
    const s = swipe.current
    swipe.current = null
    if (!s) return
    e.currentTarget.style.transform = e.currentTarget.style.transition = ''
    setOpen(s.dx === null ? false : s.dx < -SWIPE / 2) // a tap closes it
  }

  return (
    <div className="swipe-row" ref={row}>
      <button type="button" className="swipe-row-delete" aria-label={label}
        onClick={() => { setOpen(false); onDelete() }}>{TrashIcon}</button>
      <div className={`swipe-row-body ${className}${open ? ' open' : ''}`}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        {children}
      </div>
    </div>
  )
}
