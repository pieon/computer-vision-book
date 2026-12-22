import { useEffect, useState } from 'react'
import { nanoid } from 'nanoid'
import Home from './pages/Home.jsx'
import Scanner from './pages/Scanner.jsx'
import Library from './pages/Library.jsx'
import Readers from './pages/Readers.jsx'
import Admin from './pages/Admin.jsx'
import { getJson, getReader, setReader, showAvatar } from './api.js'

export default function App() {
  const [screen, setScreen] = useState('home') // tab: 'home' | 'library'
  const [bookId, setBookId] = useState(null) // new book being scanned
  const [resume, setResume] = useState(null) // { id, cast, page } from Home
  const [reader, setReaderState] = useState(getReader) // who's reading, remembered on this device
  const pick = (name) => { setReader(name); setReaderState(name); setScreen('home'); setResume(null) }

  // The reader's avatar, as "Reader (me)"; a reader removed on the admin page is signed out
  useEffect(() => {
    showAvatar(null)
    if (!reader) return
    getJson(`/readers/${encodeURIComponent(reader)}`).then((r) => showAvatar(r.avatar)).catch((e) => {
      if (e.status === 404) { setReader(null); setReaderState(null) }
    })
  }, [reader])

  if (new URLSearchParams(location.search).has('admin')) return <Admin /> // /?admin: add and remove participants
  if (!reader) return <Readers onPick={pick} />

  if (bookId) {
    return <Scanner bookId={bookId} onDone={() => { setBookId(null); setScreen('library') }} onCancel={() => { setBookId(null); setScreen('home') }} />
  }

  // the Library tab opens the plain Library
  const nav = { onHome: () => setScreen('home'), onLibrary: () => { setResume(null); setScreen('library') }, onScan: () => setBookId(nanoid(10)) }
  if (screen === 'library') return <Library {...nav} resume={resume} />
  return <Home {...nav} reader={reader} onSwitch={() => pick(null)} onOpenBook={(r) => { setResume(r); setScreen('library') }} />
}
