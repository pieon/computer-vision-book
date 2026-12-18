// Stream the mic to /listen (Deepgram). Returns a stop function.
export function listen(mic, reading, book, onText) {
  let recorder
  const query = new URLSearchParams({ reading, book }) // book: for Home's reading time
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/listen?${query}`)
  socket.onopen = () => {
    console.log('[stt] connected')
    recorder = new MediaRecorder(new MediaStream([mic]), { mimeType: 'audio/webm' })
    let sending = Promise.resolve()
    recorder.ondataavailable = (e) => {
      sending = sending
        .then(() => e.data.arrayBuffer())
        .then((bytes) => { if (socket.readyState === WebSocket.OPEN) socket.send(bytes) })
        .catch((err) => console.log('[stt] chunk failed:', err))
    }
    recorder.start(100) // a webm/opus chunk every 100 ms
  }
  socket.onmessage = (e) => {
    const { transcript, final } = JSON.parse(e.data)
    console.log('[stt]', final === 'end' ? 'utterance end' : final ? 'final:' : 'interim:', transcript)
    onText(transcript, final)
  }
  socket.onclose = (e) => console.log('[stt] closed', e.code)
  return () => {
    if (recorder?.state === 'recording') recorder.stop()
    socket.close()
  }
}
