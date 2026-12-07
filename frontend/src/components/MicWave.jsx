import { useEffect, useRef } from 'react'
import { micMeter } from '../sounds.js'

const BARS = 36
const STEP_MS = 70 // a new bar this often; bars scroll left like Voice Memos
const FLOOR = 0.004 // mic RMS treated as silence (room hiss after noise suppression)
const GAIN = 10 // tune by ear: speech RMS ~0.02-0.1 -> 40-100% bar height
const SPEECH = 0.2 // bar height (0-1) that counts as talking, for onQuiet. Tune by ear.
const QUIET_MS = 8000

// Reader's turn: the mic's loudness as a scrolling bar waveform. onQuiet() after each QUIET_MS without talking.
export function MicWave({ track, className = '', onQuiet }) {
  const canvasRef = useRef(null)
  const quietRef = useRef(onQuiet)
  quietRef.current = onQuiet
  useEffect(() => {
    const canvas = canvasRef.current
    const meter = track ? micMeter(track) : null
    const levels = new Array(BARS).fill(0)
    let peak = 0, last = performance.now(), talked = last, frame
    const draw = (now) => {
      peak = Math.max(peak, meter ? meter.level() : 0)
      if (now - last >= STEP_MS) {
        levels.shift()
        levels.push(Math.min(1, Math.sqrt(Math.max(0, peak - FLOOR) * GAIN)))
        if (levels.at(-1) >= SPEECH) talked = now
        else if (now - talked >= QUIET_MS) { talked = now; quietRef.current?.() }
        peak = 0
        last = now
      }
      const dpr = window.devicePixelRatio || 1
      const { width, height } = canvas.getBoundingClientRect()
      if (canvas.width !== Math.round(width * dpr)) { canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr) }
      const g = canvas.getContext('2d')
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, width, height)
      const slot = width / BARS, bar = slot * 0.55
      levels.forEach((v, i) => {
        const h = Math.max(bar, v * height) // silence = a dot
        g.globalAlpha = 0.35 + 0.65 * (i / (BARS - 1)) // older bars dimmer
        g.fillStyle = '#5b9bff'
        g.beginPath()
        const args = [i * slot + (slot - bar) / 2, (height - h) / 2, bar, h]
        if (g.roundRect) g.roundRect(...args, bar / 2)
        else g.rect(...args) // Safari < 16
        g.fill()
      })
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame); meter?.stop() }
  }, [track])
  return <canvas ref={canvasRef} className={`reader-wave ${className}`} aria-label="Your turn to read" role="img" />
}
