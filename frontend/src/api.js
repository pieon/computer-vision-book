// The chosen reader profile ("Who's reading?"), remembered on this device
let reader = (() => { try { return localStorage.getItem('reader') } catch { return null } })()
export const getReader = () => reader
export function setReader(name) {
  reader = name
  try { name ? localStorage.setItem('reader', name) : localStorage.removeItem('reader') } catch { /* private mode: not remembered */ }
}

// All backend requests: check status, parse JSON, readable errors; sends the reader (URL-encoded: any script)
export async function request(url, options) {
  const headers = reader ? { ...options?.headers, 'X-Reader': encodeURIComponent(reader) } : options?.headers
  const res = await fetch(url, { ...options, headers })
  if (!res.ok) {
    const err = new Error(`server error ${res.status}`)
    err.status = res.status
    throw err
  }
  return res.status === 204 ? null : res.json()
}

export const getJson = (url) => request(url)

// The book inside a /books reply (stored as [{ Book }])
export const bookOf = (doc) => doc?.[0].Book
export const getBook = (id) => getJson(`/books/${id}`).then(bookOf)

// DELETE that also counts "already gone" (404) as done.
export const remove = (url) => request(url, { method: 'DELETE' }).catch((e) => { if (e.status !== 404) throw e })

// Console line of a photo request's time: client stages, server steps, network
export function timing(client, server, requestMs) {
  const ms = (v) => `${Math.round(v)}ms`
  const serverMs = Object.values(server).reduce((a, b) => a + b, 0) * 1000
  const clientMs = Object.values(client).reduce((a, b) => a + b, 0)
  return [...Object.entries(client).map(([k, v]) => `${k} ${ms(v)}`),
    `| request ${ms(requestMs)} = server ${ms(serverMs)} [${Object.entries(server).map(([k, v]) => `${k} ${ms(v * 1000)}`).join(' ')}]`,
    `+ network ${ms(requestMs - serverMs)} | total ${ms(clientMs + requestMs)}`].join(' ')
}

// Read-aloud clip URL for `text` in a Gemini voice (cached on the server)
// A parent avatar's picture (public/avatars, from the CA app); 24 of them
export const AVATARS = 24
export const avatarUrl = (i) => `/avatars/adult${i}.png`
// Draw the signed-in reader's avatar as "Reader (me)" everywhere (.cast-agent-reader in index.css); null = the plain white orb
export function showAvatar(i) {
  const root = document.documentElement
  if (i == null) {
    root.style.removeProperty('--me-avatar')
    delete root.dataset.meAvatar
  } else {
    root.style.setProperty('--me-avatar', `url(${avatarUrl(i)})`)
    root.dataset.meAvatar = ''
  }
}

export const ttsUrl = (text, voice) => `/tts?${new URLSearchParams({ text, voice })}`
