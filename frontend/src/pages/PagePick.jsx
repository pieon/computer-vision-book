import { useEffect, useRef } from 'react'

// After a decision-model turn: "which page are you on?", a swipeable row opened on its guess.
// With onStay (a turn seen mid-reading): another title, and "No, keep reading"
export default function PagePick({ id, pages, guess, onPick, title = 'Which page are you on?', onStay }) {
  const guessRef = useRef(null)
  useEffect(() => { guessRef.current?.scrollIntoView({ inline: 'center', block: 'nearest' }) }, [])
  return (
    <div className="page-pick" role="dialog" aria-label={title}>
      <h2 className="h4">{title}</h2>
      <p className="text-secondary">Swipe to find it, then tap it.</p>
      <div className="page-pick-row">
        {pages.map((p, i) => (
          <button type="button" key={p.key} ref={i === guess ? guessRef : null}
            className={`page-pick-item${i === guess ? ' guess' : ''}`} onClick={() => onPick(i)}>
            <img src={`/images/${id}/${p.img}`} alt="" loading="lazy" />
            <span>Page {i + 1}</span>
          </button>
        ))}
      </div>
      {onStay && <button type="button" className="btn btn-outline-light" onClick={onStay}>No, keep reading</button>}
    </div>
  )
}
