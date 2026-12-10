import { useEffect, useState } from 'react'
import { getJson, request } from '../api.js'

// "Who's reading?": pick a reader profile (a name or a participant code), or add one. No passwords.
export default function Readers({ onPick }) {
  const [names, setNames] = useState(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    getJson('/readers').then(setNames).catch((e) => setError(e.message))
  }, [])

  async function add(e) {
    e.preventDefault()
    const n = name.trim()
    if (!n) return
    try {
      await request('/readers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) })
      onPick(n)
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="home">
      <h1 className="home-title">Who's reading?</h1>
      {error && <div className="alert alert-danger">Couldn't load readers: {error}</div>}

      {names?.length > 0 && (
        <section className="home-card" aria-label="Readers">
          <ul className="readers-list">
            {names.map((n) => (
              <li key={n}><button type="button" className="btn btn-outline-light" onClick={() => onPick(n)}>{n}</button></li>
            ))}
          </ul>
        </section>
      )}

      <form className="home-card readers-add" onSubmit={add}>
        <label htmlFor="reader-name">New reader</label>
        <input id="reader-name" className="form-control" value={name} maxLength={30} autoComplete="off"
          placeholder="Name or code, e.g. P01" onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={!name.trim()}>Add reader</button>
      </form>
    </div>
  )
}
