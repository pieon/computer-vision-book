// Page-turn detection while the reader waits on a page: ORB photo matching, motion sheets, and the decision model.
import { request, timing } from './api.js'
import { frameBuffer, frameSheet, snap, watchMotion } from './camera.js'
import { FALLBACK_AFTER, mixedStep, ORB_SURE, START } from './fallback.js'

// Page-turn check: 'orb', 'decision', or 'mixed' (ORB, decision model as fallback)
const TURN_CHECK = 'mixed'
// With 'decision', also run 'mixed' log-only
const SHADOW_MIXED = true
// Save a frame sheet of each flip
const SAVE_SHEETS = true
// Motion % that starts a burst
const SHEET_MOTION = 7
// Scanner's bar: reaches and taps peaked below this, turns at 11-35 (2026-12-28 scans). Readings had turns below 10.
const FLIP_MOTION = 10
// Frames before / after the peak
const SHEET_BEFORE = 5
const SHEET_AFTER = 5

// Console badges
const BADGE = {
  orb: 'background:#1e6fd9;color:#fff;font-weight:bold;border-radius:3px',
  decision: 'background:#e67e22;color:#fff;font-weight:bold;border-radius:3px',
  sheet: 'background:#8e44ad;color:#fff;font-weight:bold;border-radius:3px',
  mixed: 'background:#16a085;color:#fff;font-weight:bold;border-radius:3px',
  yes: 'color:#27ae60;font-weight:bold', // turned / moving
  no: 'color:inherit',
  err: 'color:#e74c3c;font-weight:bold',
}

// ORB page check: snap, POST /turn, onReply, then the next one after `gap` ms (0: nonstop). Returns a stop function.
function orbLoop(video, query, onReply, name = 'ORB', gap = 0) {
  let stopped = false
  let timer = null
  const check = () => {
    if (stopped || !video.srcObject?.active) return // stopped, or camera stopped
    if (!video.videoWidth) { timer = setTimeout(check, gap || 500); return } // camera not showing frames yet
    const snapAt = performance.now()
    snap(video, ({ blob, url }) => {
      URL.revokeObjectURL(url)
      const sentAt = performance.now()
      request(`/turn?${query}`, { method: 'POST', body: blob })
        .then((reply) => onReply(reply, { blob, snapAt, sentAt, stopped }))
        .catch((e) => console.log(`%c ${name} %c failed`, BADGE.orb, BADGE.err, e))
        .finally(() => { if (!stopped) timer = setTimeout(check, gap) })
    }, { maxWidth: 1400, quality: 0.8 })
  }
  check()
  return () => { stopped = true; clearTimeout(timer) }
}

// While lines are read and while waiting for the turn: one ORB photo every PEEK_MS against every page; onPage(p) when ORB is sure the book shows another page.
// No motion sheets, no decision model. ponytail: one sure reply asks; require 2 in a row if prompts come falsely
export const PEEK_MS = 2000
export function peekTurn(video, query, page, onPage) {
  let stopped = false
  const stop = orbLoop(video, `${query}&every=1`, ({ page: p, scores, version }) => { // every: any page, back or ahead
    const n = scores[p]?.inliers ?? 0
    console.log(`%c PEEK %c page ${page + 1} → ${p + 1} · ${n} inliers${version ? ` · version ${version}` : ''}`, BADGE.orb, BADGE.no)
    if (!stopped && p !== page && n >= ORB_SURE) onPage(p)
  }, 'PEEK', PEEK_MS)
  return () => { stopped = true; stop() }
}

const TURN_CHECKS = {
  orb(video, query, page, goTo, onOrb) {
    return orbLoop(video, query, ({ page: p, scores, version, times }, { blob, sentAt, stopped }) => {
      if (!stopped) onOrb?.({ page: p, scores })
      // per page: inliers / keypoints (good = passed the ratio test)
      const counts = (s) => Object.entries(s).map(([k, v]) => `p${+k + 1} ${v.inliers}/${v.total} (good ${v.good})`).join(' · ')
      const verdict = (to) => (to !== page ? `TURNED to page ${to + 1}` : 'same page')
      const after = stopped ? ' · (after turn)' : ''
      const via = version ? ` · via reading version ${version}` : '' // matched a saved reading photo
      console.log(`%c ORB %c page ${page + 1} → ${verdict(p)} · ${counts(scores)} · 25 to turn${via}${after}`,
        BADGE.orb, p !== page ? BADGE.yes : BADGE.no,
        `| ${Math.round(blob.size / 1024)} KB |`, timing({}, times, performance.now() - sentAt))
      if (!stopped && p !== page) goTo(p)
    })
  },

  // Decision model on motion sheets; turns only on a sure "page_turn" (turn.py TURN_P)
  decision(video, query, page, goTo) {
    let stopped = false
    let deciding = false
    let stopSheet = () => {}
    const sheet = () => {
      stopSheet = frameSheet(video, ({ blob, ms }) => {
        if (!stopped) sheet() // start the next sheet right away
        if (deciding) return
        deciding = true
        const sentAt = performance.now()
        request(`/turn/decide?${query}`, { method: 'POST', body: blob })
          .then(({ choice, page_turn: turned, p, error, saved, times }) => {
            const answer = error ? `error ${error}` : turned ? `PAGE TURN (p ${p}) → page ${page + 2}`
              : choice === 'page_turn' ? `page_turn (p ${p}), below the cutoff (turn.py TURN_P): not turned` : `${choice} (p ${p})`
            console.log(`%c DECISION %c page ${page + 1} · ${answer}${stopped ? ' · (after turn)' : ''}`,
              BADGE.decision, error ? BADGE.err : turned ? BADGE.yes : BADGE.no,
              `| ${saved} |`, timing({ capture: ms }, times, performance.now() - sentAt))
            if (!stopped && turned) goTo(page + 1, 'decision')
          })
          .catch((e) => console.log('%c DECISION %c failed', BADGE.decision, BADGE.err, e))
          .finally(() => { deciding = false })
      })
    }
    sheet()
    return () => { stopped = true; stopSheet() }
  },
}

// A frame sheet around each motion peak (a flip), passed to onSheet and saved if SAVE_SHEETS
function recordSheets(video, query, page, onSheet, motion = SHEET_MOTION) {
  const buffer = frameBuffer(video)
  let recording = false
  let burst = null // { max, at } of this burst
  const stopMotion = watchMotion(video, (score) => {
    if (score > motion) {
      if (!burst || score > burst.max) burst = { max: score, at: performance.now() }
      return
    }
    if (!burst) return
    const peak = burst // burst over
    burst = null
    if (recording) return
    recording = true
    buffer.sheet(peak.at, SHEET_BEFORE, SHEET_AFTER, ({ blob }) => {
      recording = false // the next burst can start now; the save below runs in the background
      onSheet?.({ blob, peak: peak.max, at: peak.at })
      if (!SAVE_SHEETS) return
      request(`/turn/sheet?${query}&motion=${peak.max.toFixed(1)}&trigger=peak`, { method: 'POST', body: blob })
        .then(({ saved }) => console.log(`%c SHEET %c page ${page + 1} · peak ${peak.max.toFixed(1)}% → ${saved}`,
          BADGE.sheet, BADGE.no))
        .catch((e) => console.log('%c SHEET %c failed', BADGE.sheet, BADGE.err, e))
    })
  })
  return () => { stopMotion(); buffer.stop() }
}

// Page turns for the Scanner: every motion-peak sheet (above FLIP_MOTION) goes to the decision model, each its own
// call, so a hand's reach or a tap judged first can't crowd out the turn; onTurn() on any sure page_turn. Returns stop.
export function watchFlip(video, query, page, onTurn) {
  let stopped = false
  const stopSheets = recordSheets(video, query, page, ({ blob, peak }) => {
    if (stopped) return
    request(`/turn/decide?${query}`, { method: 'POST', body: blob })
      .then(({ choice, page_turn: turned, p, error }) => {
        console.log(`%c FLIP %c page ${page + 1} · peak ${peak.toFixed(0)}% · ${error ? `error ${error}` : `${choice} (p ${p})`}`,
          BADGE.decision, error ? BADGE.err : turned ? BADGE.yes : BADGE.no)
        if (turned && !stopped) onTurn()
      })
      .catch((e) => console.log('%c FLIP %c failed', BADGE.decision, BADGE.err, e))
  }, FLIP_MOTION)
  return () => { stopped = true; stopSheets() }
}

// Mixed method: ORB + motion sheets through fallback.js mixedStep. With goTo it turns the page;
// without, it only logs, lingering up to MIXED_LINGER_MS after stop() for its answer.
const MIXED_LINGER_MS = 6000
function mixedCheck(video, query, page, goTo = null, onOrb = null) {
  let state = START
  let stopped = false // lingering for an answer
  let finished = false
  let linger = null
  let orbPage = page + 1 // ORB's latest page
  const say = (msg, style = BADGE.no) => console.log(`%c MIXED %c page ${page + 1} · ${msg}${stopped ? ' · (after turn)' : ''}`,
    BADGE.mixed, style)
  function finish() {
    if (finished) return
    finished = true
    clearTimeout(linger)
    stopOrb()
  }
  function feed(event) {
    const r = mixedStep(state, event)
    state = r.state
    if (r.log) say(r.log, r.action?.done ? BADGE.yes : BADGE.no)
    if (goTo && !stopped && r.action?.done) goTo(r.action.done === 'orb' ? orbPage : page + 1, r.action.done)
    for (const { blob } of r.action?.decide ?? []) { // one call per sheet; any page_turn turns the page
      request(`/turn/decide?${query}`, { method: 'POST', body: blob })
        .then(({ choice, page_turn: turned, p, error }) => feed({ type: 'decision', turned, choice, p, error }))
        .catch((e) => feed({ type: 'decision', turned: false, error: e.message }))
    }
    if (stopped && (state.done || (event.type === 'decision' && !state.asking))) finish()
  }
  const stopOrb = orbLoop(video, query, ({ page: p, scores, version }, { snapAt }) => {
    if (finished) return
    if (!stopped) onOrb?.({ page: p, scores })
    if (version) say(`ORB matched page ${p + 1} via reading version ${version}`)
    if (p !== page) orbPage = p
    feed({ type: 'orb', next: p !== page, current: scores[page]?.inliers ?? 0, at: snapAt })
  }, 'MIXED ORB')
  return {
    onSheet: ({ blob, peak, at }) => feed({ type: 'sheet', blob, peak, at }),
    stop() {
      if (stopped) return
      stopped = true
      if (goTo || state.done) return finish()
      linger = setTimeout(() => {
        const n = state.candidates.length
        say(`no answer within ${MIXED_LINGER_MS / 1000} s (${n} candidate sheet${n === 1 ? '' : 's'}, ORB unsure ${state.unsure}/${FALLBACK_AFTER}${state.asking ? `, ${state.asking} model answer${state.asking === 1 ? '' : 's'} still to come` : ''})`)
        finish()
      }, MIXED_LINGER_MS)
    },
  }
}

// Watch `video` for a turn from `page`: goTo(newPage, by) on a turn, onOrb({ page, scores }) on each ORB reply.
// Returns a stop function.
export function watchTurn(video, query, page, goTo, onOrb) {
  const mixed = TURN_CHECK === 'mixed' ? mixedCheck(video, query, page, goTo, onOrb)
    : SHADOW_MIXED && TURN_CHECK === 'decision' ? mixedCheck(video, query, page, null, onOrb) : null
  const stopCheck = TURN_CHECK === 'mixed' ? () => {} : TURN_CHECKS[TURN_CHECK](video, query, page, goTo, onOrb)
  const stopSheets = (SAVE_SHEETS && TURN_CHECK !== 'decision') || mixed
    ? recordSheets(video, query, page, mixed?.onSheet) : () => {}
  return () => { stopCheck(); stopSheets(); mixed?.stop() }
}
