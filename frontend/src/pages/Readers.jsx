import { useState } from 'react'
import { AVATARS, avatarUrl, getJson, request } from '../api.js'

// Sign-in: a participant types the code they were added with on the admin page (/?admin); the first time,
// they pick the parent avatar. No passwords, and no list of participants.
export default function Readers({ onPick }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [avatarFor, setAvatarFor] = useState(null) // the participant signing in for the first time
  const [avatar, setAvatar] = useState(null)

  async function signIn(e) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const { name, avatar: a } = await getJson(`/readers/${encodeURIComponent(code.trim())}`)
      if (a === null) setAvatarFor(name)
      else onPick(name)
    } catch (err) {
      setError(err.status === 404 ? "That code isn't on the list. Check it and try again." : `Couldn't sign in: ${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    try {
      await request(`/readers/${encodeURIComponent(avatarFor)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar }) })
      onPick(avatarFor)
    } catch (err) {
      setError(`Couldn't save the avatar: ${err.message}`)
    }
  }

  if (avatarFor) return (
    <div className="home avatar-page">
      <div className="avatar-head">
        <h1 className="home-title">Pick the parent's avatar</h1>
        <span className="home-sub">{avatarFor}</span>
      </div>
      {error && <div className="alert alert-danger">{error}</div>}
      <div className="avatar-grid" role="radiogroup" aria-label="Parent avatar">
        {Array.from({ length: AVATARS }, (_, i) => avatarUrl(i)).map((src, i) => (
          <button key={src} type="button" role="radio" aria-checked={avatar === i} aria-label={`Avatar ${i + 1}`}
            className={`avatar-pick${avatar === i ? ' selected' : ''}`} onClick={() => setAvatar(i)}>
            <img src={src} alt="" draggable={false} />
          </button>
        ))}
      </div>
      <button type="button" className="btn btn-outline-light avatar-nav left" aria-label="Back"
        onClick={() => { setAvatarFor(null); setAvatar(null); setError('') }}>‹</button>
      <button type="button" className="btn btn-outline-light avatar-nav right" aria-label="Next" disabled={avatar === null} onClick={save}>›</button>
    </div>
  )

  return (
    <div className="home">
      <h1 className="home-title">Who's reading?</h1>
      {error && <div className="alert alert-danger">{error}</div>}
      <form className="home-card readers-add" onSubmit={signIn}>
        <label htmlFor="reader-code">Your code</label>
        <input id="reader-code" className="form-control" value={code} maxLength={30} autoComplete="off" autoCapitalize="characters"
          autoCorrect="off" spellCheck={false} placeholder="e.g. P01" onChange={(e) => setCode(e.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={!code.trim() || busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  )
}
