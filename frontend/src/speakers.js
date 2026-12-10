// "Bram and Papa" -> ["Bram", "Papa"], but only when every part is one of `names` (the book's characters).
// Anything else ("Mr. and Mrs. Mallard", "Bram and his dad", "Everyone") stays one speaker: [name].
const SEP = /\s*(?:,|&|\+|\band\b)\s*/i

export function speakersOf(name, names) {
  const known = new Map([...names].map((n) => [n.toLowerCase(), n]))
  const parts = name.split(SEP).map((p) => p.trim().replace(/[.!?]+$/, '')).filter(Boolean)
  const hits = parts.map((p) => known.get(p.toLowerCase()))
  return parts.length > 1 && hits.every(Boolean) ? [...new Set(hits)] : [name]
}
