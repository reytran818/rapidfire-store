import type { TrackEvent } from "./types"

// The only module the rest of the app imports. It is tiny on purpose: the
// engine (visitor id, batching, FingerprintJS, pixels) is a separate chunk that
// loads after first paint and only once the age gate is passed. Until that
// engine attaches, events wait in a short queue; when tracking is off
// `track()` does nothing at all.

type Sink = (event: TrackEvent) => void

const QUEUE_LIMIT = 50
// "unknown" until <TrackingBoot> has read the config (components deeper in the tree run their
// effects first, so their events must wait rather than be lost); then "on" or "off".
let state: "unknown" | "on" | "off" = "unknown"
let sink: Sink | null = null
const queue: { event: TrackEvent; onTaken?: () => void }[] = []

/** Called by <TrackingBoot> with whether anything should be captured at all. */
export function setTrackingActive(on: boolean) {
  state = on ? "on" : "off"
  if (!on) queue.length = 0
}

/**
 * `onTaken` runs once the engine has actually taken the event (immediately if it
 * is attached, else when it attaches). It never runs when tracking is off or the
 * event is dropped, so a caller can remember "reported" only for real.
 */
export function track(event: TrackEvent, onTaken?: () => void) {
  if (state === "off" || typeof window === "undefined") return
  if (sink) {
    try {
      sink(event)
      onTaken?.()
    } catch {
      // Tracking must never break the page.
    }
  } else if (queue.length < QUEUE_LIMIT) {
    queue.push({ event, onTaken })
  }
}

/** Called by the engine once it is ready; replays what waited. */
export function attachSink(next: Sink) {
  sink = next
  for (const { event, onTaken } of queue.splice(0)) track(event, onTaken)
}


/** True once tracking is known to be on (used to show controls that only make sense while it runs). */
export const isTrackingOn = () => state === "on"
