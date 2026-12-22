import { useEffect, useState } from 'react'
import { avatarUrl, getJson, request } from '../api.js'

// Admin (/?admin): the only place participants are added or removed. They pick their parent avatar at their first sign-in.
export default function Admin() {
  const [list, setList] = useState(null) // [{ name, avatar }]
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  const load = () => getJson('/readers').then(setList).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])

  async function change(what, url, options) {
    setError('')
    try {
      await request(url, options)
      await load()
    } catch (e) {
      setError(`Couldn't ${what}: ${e.message}`)
    }
  }

  function add(e) {
    e.preventDefault()
    const n = name.trim()
    if (!n) return
    if (list?.some((r) => r.name === n)) return setError(`${n} is already a participant.`)
    change('add', '/readers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) })
      .then(() => setName(''))
  }

  function remove(n) {
    if (!confirm(`Remove ${n}? Their books and reading time are kept, and come back if ${n} is added again.`)) return
    change('remove', `/readers/${encodeURIComponent(n)}`, { method: 'DELETE' })
  }

  return (
    <div className="home">
      <h1 className="home-title">Participants</h1>
      {error && <div className="alert alert-danger">{error}</div>}

      <section className="home-card" aria-label="Participants">
        <h2>{list ? `${list.length} participant${list.length === 1 ? '' : 's'}` : 'Loading…'}</h2>
        {list?.length > 0 && (
          <ul className="admin-list">
            {list.map(({ name: n, avatar: a }) => (
              <li key={n}>
                {a === null
                  ? <span className="reader-avatar-none" title="No avatar picked yet" />
                  : <img className="reader-avatar" src={avatarUrl(a)} alt="" />}
                <span className="admin-name">{n}</span>
                <button type="button" className="btn btn-outline-danger" onClick={() => remove(n)}>Remove</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form className="home-card readers-add" onSubmit={add}>
        <label htmlFor="admin-name">Add participant</label>
        <input id="admin-name" className="form-control" value={name} maxLength={30} autoComplete="off"
          placeholder="Name or code, e.g. P01" onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={!name.trim()}>Add</button>
      </form>

      <p className="home-sub"><a href="/">Back to the app</a></p>
    </div>
  )
}
