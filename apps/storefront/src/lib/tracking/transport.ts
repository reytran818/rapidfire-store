import type { WireEvent } from "./wire"

// Batches events and sends them to the first-party /api/vt route with
// navigator.sendBeacon (which survives the page closing), falling back to a
// keep-alive fetch. Nothing is sent until there is something to send; a flush
// happens 5 seconds after the first queued event, when 15 events wait, and
// when the page is hidden or closed.

export type { WireEvent } from "./wire"

export type Attribution = {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_term?: string
  utm_content?: string
  referrer?: string
  landing?: string
}

type Context = () => { vid: string; sid: string; fp: string | null; attr: Attribution | null }

const ENDPOINT = "/api/vt"
const FLUSH_AFTER_MS = 5000
const MAX_BATCH = 15

const buffer: (WireEvent & { at: number })[] = []
let timer: number | undefined
let context: Context | null = null
let attrSentFor: string | null = null
let gate: Promise<unknown> | null = null

/** Holds the next flush until `promise` settles (used to wait for the device fingerprint). A closing page is never held. */
export function holdFlush(promise: Promise<unknown>) {
  gate = promise
}

export function startTransport(ctx: Context) {
  context = ctx
  const flushNow = () => flush(true)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushNow()
  })
  window.addEventListener("pagehide", flushNow)
}

export function queueEvent(event: WireEvent) {
  buffer.push({ ...event, at: Date.now() })
  if (buffer.length >= MAX_BATCH) flush()
  else if (timer === undefined) timer = window.setTimeout(flush, FLUSH_AFTER_MS)
}

function post(body: string) {
  try {
    const blob = new Blob([body], { type: "text/plain;charset=UTF-8" })
    if (navigator.sendBeacon?.(ENDPOINT, blob)) return
  } catch {
    // fall back to fetch
  }
  try {
    void fetch(ENDPOINT, { method: "POST", body, keepalive: true, headers: { "content-type": "text/plain;charset=UTF-8" } }).catch(() => {})
  } catch {
    // tracking never breaks the page
  }
}

export function flush(force = false) {
  if (timer !== undefined) {
    window.clearTimeout(timer)
    timer = undefined
  }
  if (!context || buffer.length === 0) return
  if (gate && !force) {
    const waiting = gate
    void waiting.then(() => {
      if (gate === waiting) gate = null
      flush()
    })
    return
  }
  const { vid, sid, fp, attr } = context()
  const now = Date.now()
  const events = buffer.splice(0, 25).map(({ at, ...e }) => ({ ...e, t: Math.max(0, now - at) }))
  const sendAttr = attr && attrSentFor !== sid && events.some((e) => e.landing)
  if (sendAttr) attrSentFor = sid
  post(JSON.stringify({ v: 1, vid, sid, ...(fp ? { fp } : {}), ...(sendAttr ? { attr } : {}), events }))
  if (buffer.length > 0) timer = window.setTimeout(flush, FLUSH_AFTER_MS)
}

