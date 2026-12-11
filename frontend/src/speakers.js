// "Bram and Papa" -> ["Bram", "Papa"] when at least one part is one of `names` (the book's characters) and every
// other part is a capitalized name ("Teacher and Principal" -> ["Teacher", "Principal"]: the principal never speaks alone).
// Anything else ("Mr. and Mrs. Mallard", "Bram and his dad", "Frog and Toad", "Everyone") stays one speaker: [name].
const SEP = /\s*(?:,|&|\+|\band\b)\s*/i
const TITLE = /^(mr|mrs|ms|miss|dr|st)$/i // "Mr." alone is half a name, not a speaker

export function speakersOf(name, names) {
  const known = new Map([...names].map((n) => [n.toLowerCase(), n]))
  const parts = name.split(SEP).map((p) => p.trim().replace(/[.!?]+$/, '')).filter(Boolean)
  const hits = parts.map((p) => known.get(p.toLowerCase()) ?? (/^[A-Z]/.test(p) && !TITLE.test(p) ? p : null))
  const split = parts.length > 1 && hits.every(Boolean) && parts.some((p) => known.has(p.toLowerCase()))
  return split ? [...new Set(hits)] : [name]
}
