import nlp from 'compromise'
import { doubleMetaphone } from 'double-metaphone'
import { distance } from 'fastest-levenshtein'
import numberToWords from 'number-to-words'

// Convert numeral number to written word
function numbersToWords(text) {
  return text.replace(/\b\d+\.\d+\b|\b(\d+)(st|nd|rd|th)?\b/g, (match, digits, suffix) => {
    if (digits === undefined || Number(digits) > 9999) return match
    return suffix ? numberToWords.toWordsOrdinal(Number(digits)) : numberToWords.toWords(Number(digits))
  })
}

// Use Compromise to expand contractions. I'm -> I am
function expandContractions(text) {
  const doc = nlp(text)
  doc.contractions().expand()
  return doc.text()
}

// Lowercase words, no punctuation: "Twenty-one, Zoe's!" -> ["twenty", "one", "zoes"]
export function words(text) {
  return text.toLowerCase().replace(/-/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean)
}

// The line as word lists: as written, plus expanded
export function variants(line) {
  const text = line.toLowerCase().replace(/[‘’]/g, "'")
  const expanded = expandContractions(numbersToWords(text))
  const lists = [words(text), words(expanded)].filter((w) => w.length)
  return lists.length === 2 && lists[0].join(' ') === lists[1].join(' ') ? [lists[0]] : lists
}

// Primary Double Metaphone code: how the word sounds ("charlotte" and "sharlot" -> XRLT)
const codes = new Map()
function sound(w) {
  if (!codes.has(w)) codes.set(w, doubleMetaphone(w)[0])
  return codes.get(w)
}

// Same word: exact, one letter off, or same sound. Tiny words only match exactly ("a"/"i", "at"/"it" sound alike)
export function sameWord(a, b) {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 3) return false
  const off = Math.min(a.length, b.length) >= 7 ? 2 : 1 // "exclaimed" ~ "explained"
  return (Math.max(a.length, b.length) >= 4 && distance(a, b) <= off) || (!!sound(a) && sound(a) === sound(b))
}

// Split `text` at the first pause (comma, ellipsis, dash, . ! ?) at or after `word`: [up to and incl. the pause, the rest].
// "The dog barked, then ran." + "barked" -> ["The dog barked,", "then ran."]. No word or no pause after it -> [text, ''].
export function splitAtPause(text, word) {
  const want = words(word ?? '')[0]
  const tokens = text.matchAll(/\S+/g)
  const at = want && [...tokens].find((t) => words(t[0]).includes(want))
  if (!at) return [text, '']
  const pause = /(?:\.\.\.|[,…—–.!?])[.…"'”’)\]]*/g
  pause.lastIndex = at.index
  const hit = pause.exec(text)
  if (!hit) return [text, '']
  const end = hit.index + hit[0].length
  return [text.slice(0, end).trim(), text.slice(end).trim()]
}

// Two words joined match one ("will" + "bur" ~ "wilbur"); each piece a real word, so "had" + "3" isn't "had"
const joined = (a, b, one) => a.length >= 2 && b.length >= 2 && sameWord(a + b, one)

// Line the book words up with the heard words, in order (gaps allowed).
// Besides 1:1, a book word may match two heard words ("wilbur" ~ "will bur"), and two book words one heard word ("in to" ~ "into").
function matched(line, spoken) {
  const score = line.map(() => []).concat([[]]).map(() => new Array(spoken.length + 1).fill(0))
  const move = score.map((row) => row.map(() => null))
  for (let i = 1; i <= line.length; i++) {
    for (let j = 1; j <= spoken.length; j++) {
      let best = score[i - 1][j], mv = 'skipBook'
      if (score[i][j - 1] > best) [best, mv] = [score[i][j - 1], 'skipHeard']
      const take = (ok, s, m) => { if (ok && s >= best) [best, mv] = [s, m] }
      if (i >= 2) take(joined(line[i - 2], line[i - 1], spoken[j - 1]), score[i - 2][j - 1] + 2, '2:1')
      if (j >= 2) take(joined(spoken[j - 2], spoken[j - 1], line[i - 1]), score[i - 1][j - 2] + 1, '1:2')
      take(sameWord(line[i - 1], spoken[j - 1]), score[i - 1][j - 1] + 1, '1:1')
      score[i][j] = best
      move[i][j] = mv
    }
  }
  const pairs = []
  for (let i = line.length, j = spoken.length; i > 0 && j > 0;) {
    const mv = move[i][j]
    if (mv === '1:1') pairs.push({ at: i - 1, heardAt: [j - 1], book: line[i - 1], heard: spoken[j - 1] })
    if (mv === '1:2') pairs.push({ at: i - 1, heardAt: [j - 2, j - 1], book: line[i - 1], heard: `${spoken[j - 2]} ${spoken[j - 1]}` })
    if (mv === '2:1') pairs.push(...[i - 1, i - 2].map((at) => ({ at, heardAt: [j - 1], book: line[at], heard: spoken[j - 1] })))
    if (mv === 'skipBook') i--
    else if (mv === 'skipHeard') j--
    else { i -= mv === '2:1' ? 2 : 1; j -= mv === '1:2' ? 2 : 1 }
  }
  return pairs.reverse()
}

// Were these words said in this order (gaps allowed)?
function saidInOrder(want, spoken) {
  let i = 0
  for (const said of spoken) if (i < want.length && sameWord(want[i], said)) i++
  return i === want.length
}

// Hesitation sounds, dropped from talk (from CA's speechMatcher)
const HESITATION = new Set(['uh', 'uhh', 'uhhh', 'huh', 'um', 'umm', 'ummm', 'ah', 'ahh', 'ahhh', 'er', 'err', 'eh', 'ehh',
  'hm', 'hmm', 'hmmm', 'mhm', 'mhmm', 'erm', 'ermm'])

// Word-level check: 80%, or 50% plus the last two words said in order. strict (a back part of the line): 80% only
function wordCheck(line, spoken, strict = false) {
  const pairs = matched(line, spoken)
  const share = pairs.length / line.length
  const read = share >= 0.8 || (!strict && share >= 0.5 && saidInOrder(line.slice(-2), spoken))
  return { pairs, share, read }
}

// The line, then (over 6 words) its last 75% and 50%, at least 3 words: the start may have been lost (CA's divideExpectedText)
function parts(line) {
  const out = [{ part: line, label: '' }]
  if (line.length > 6) {
    for (const pct of [0.75, 0.5]) {
      const keep = Math.ceil(line.length * pct)
      if (keep >= 3) out.push({ part: line.slice(line.length - keep), label: ` ${pct * 100}%` })
    }
  }
  return out
}

// How the line was read ('words', 'words 75%', 'words 50%'), or '' if not yet
function howRead(lineVariants, spoken) {
  for (const line of lineVariants) {
    for (const { part, label } of parts(line)) {
      if (wordCheck(part, spoken, part !== line).read) return `words${label}`
    }
  }
  return ''
}

// Check if the line has been read based on the spoken text.
// Read = the word-level check on the line or its back part. The report (share, matches, ...) is the word-level one on the full line.
// outside: heard words before the first / after the last matched word: talk, not the line (words between are mishearings)
export function isRead(lineVariants, heard) {
  const spoken = words(heard)
  const talk = (ws) => ws.filter((w) => !HESITATION.has(w))
  // just punctuation: nothing to wait for
  if (!lineVariants.length) return { read: true, how: 'empty', share: 1, matches: [], missed: [], unmatched: spoken, outside: { before: [], after: talk(spoken) } }
  const checks = lineVariants.map((line) => ({ line, ...wordCheck(line, spoken) }))
  const { line, pairs, share } = checks.find((c) => c.read) ?? checks.reduce((a, b) => (b.share > a.share ? b : a))
  const used = pairs.flatMap((p) => p.heardAt)
  const how = howRead(lineVariants, spoken)
  return {
    read: !!how,
    how,
    share,
    matches: pairs.map(({ book, heard }) => ({ book, heard })),
    missed: line.filter((_, i) => !pairs.some((p) => p.at === i)),
    unmatched: spoken.filter((_, j) => !used.includes(j)),
    outside: used.length
      ? { before: talk(spoken.slice(0, Math.min(...used))), after: talk(spoken.slice(Math.max(...used) + 1)) }
      : { before: [], after: talk(spoken) },
  }
}

// Talk in this final: 2+ words before / after the line, minus words that are the next lines being read
// (one final often runs from this line into the next, or the tracker is a line behind)
export function talkIn(lineVariants, nextVariants, text) {
  const { before, after } = isRead(lineVariants, text).outside
  const spill = after.length && nextVariants.length ? isRead(nextVariants, after.join(' ')).outside : null
  return [before, ...(spill ? [spill.before, spill.after] : [after])].filter((side) => side.length >= 2).flat()
}

// Sound lines (Onomatopoeia): Deepgram writes "rump" or "humph" for "RrrrUUUUmph", so one loosely similar word is enough.
// Loosely similar, after shortening repeated letters: the same word (sameWord), the same first consonant sound
// (a vowel start is always "A", so not that), or at most half the letters off.
const squash = (w) => w.replace(/(.)\1+/g, '$1') // "rrrruuuumph" -> "rumph"
function looseWord(book, heard) {
  const a = squash(book), b = squash(heard)
  if (!a || !b) return false
  const first = sound(a)?.[0]
  return sameWord(a, b) || (!!first && first !== 'A' && first === sound(b)?.[0])
    || distance(a, b) <= Math.floor(Math.max(a.length, b.length) / 2)
}
export function soundRead(line, heard) {
  const book = words(line)
  return words(heard).some((h) => book.some((w) => looseWord(w, h)))
}

// Karaoke: positions of the line's words (as written) matched in the heard words
export function readWords(line, heard) {
  return [...new Set(matched(words(line), words(heard)).map((p) => p.at))]
}
