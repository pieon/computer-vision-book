// Voice agents: a Gemini voice, color and shape each (shape = border-radius, w = width / height)
export const VOICES = [
  { name: 'Orange Opal', voice: 'Aoede', color: '#ff9f43', shape: '28%' }, // rounded square
  { name: 'Green Grant (child)', voice: 'Umbriel', color: '#2ecc71', shape: '64% 36% 58% 42% / 48% 62% 38% 52%' }, // blob
  { name: 'Yellow Yancey (child)', voice: 'Puck', color: '#f1c40f', shape: '999px', w: 1.35 }, // wide pill
  { name: 'Violet Victor', voice: 'Enceladus', color: '#9b59b6', shape: '50% 50% 50% 6%' }, // drop
  { name: 'Blue Beatrice', voice: 'Zephyr', color: '#3498db', shape: '50% 50% 10% 10% / 64% 64% 10% 10%' }, // dome
  { name: 'Ruby Randy', voice: 'Iapetus', color: '#e74c3c', shape: '6% 64%' }, // leaf
  { name: 'Coral Carly (child)', voice: 'Kore', color: '#ff7f6e', shape: '50%', w: 0.78 }, // tall egg
]
export const READER = { name: 'Reader (me)', voice: 'reader', color: '#f5f5f5', shape: '50%' } // never leaves the ring
// blink offset per voice, so they don't blink together
export const agentStyle = (agent, size) => `--c:${agent.color};--s:${size}px;--r:${agent.shape};--w:${agent.w ?? 1};--d:${(VOICES.indexOf(agent) + 1) * 0.7}s`
export const agentOf = (key) => (key === READER.voice ? READER : VOICES.find((v) => v.voice === key))

// How open a speaking mouth is at progress p (0-1) of its audio: ramps up over the first 5%,
// winds down gently over the last 12%, shut before the audio starts. Set as --open on a parent.
export const mouthOpen = (p) => p && Math.min(1, p / 0.05) * (p > 0.88 ? 1 - ((p - 0.88) / 0.12) * 0.6 : 1)

// One voice agent, optionally with its name under it.
export function VoiceAgent({ agent, size = 56, label = true }) {
  return (
    <span className="cast-agent-wrap">
      <span className={`cast-agent${agent === READER ? ' cast-agent-reader' : ''}`} style={Object.fromEntries(agentStyle(agent, size).split(';').map((d) => d.split(':')))}>
        <span className="cast-agent-mouth" />
      </span>
      {label && <span className="cast-agent-name">{agent.name}</span>}
    </span>
  )
}
