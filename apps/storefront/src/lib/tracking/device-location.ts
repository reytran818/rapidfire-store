import { readSignals, type Signals } from "./consent"
import { getVisitorId, touchSession } from "./storage"

// "Use my location" in the delivery address sheet. Called ONLY from that button's tap: the browser's
// permission prompt is never opened on its own. The point goes to the first-party /api/vt/location route
// (never to a vendor) and, in analytics, overrides the IP location for this visitor. Precise geolocation is
// sensitive personal information under California law; the line beside the button says so.

//
// Privacy choice: Global Privacy Control or the footer "Do Not Sell or Share" choice withholds the point in EVERY
// consent mode (precise location is sensitive personal information, so the stricter reading applies). It is checked
// before the browser is asked, again before the point is posted, and by the /api/vt/location proxy.

export type ShareResult = "saved" | "denied" | "unavailable" | "failed" | "opted_out"

/** False when Global Privacy Control or the "Do Not Sell or Share" choice is on. */
export function locationAllowed(signals: Signals = readSignals()): boolean {
  return !signals.gpc && !signals.dnss
}

type Geo = Pick<Geolocation, "getCurrentPosition">

export function readPosition(geo: Geo | undefined, timeoutMs = 10_000): Promise<GeolocationPosition | null> {
  if (!geo) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      geo.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60_000 })
    } catch {
      resolve(null)
    }
  })
}

export async function shareDeviceLocation(
  deps: { geo?: Geo; post?: typeof fetch; now?: () => number; signals?: () => Signals } = {}
): Promise<ShareResult> {
  const signals = deps.signals ?? readSignals
  if (!locationAllowed(signals())) return "opted_out"
  const geo = deps.geo ?? (typeof navigator !== "undefined" ? navigator.geolocation : undefined)
  if (!geo) return "unavailable"
  const pos = await readPosition(geo)
  if (!pos) return "denied"
  // The choice may have changed while the browser prompt was open.
  if (!locationAllowed(signals())) return "opted_out"
  const now = deps.now?.() ?? Date.now()
  const body = {
    vid: getVisitorId(),
    sid: touchSession(now).id,
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: Math.min(100_000, Math.max(0, pos.coords.accuracy || 0)),
    path: window.location.pathname,
    t: Math.min(600_000, Math.max(0, Math.round(now - (pos.timestamp || now)))),
  }
  try {
    const res = await (deps.post ?? fetch)("/api/vt/location", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    })
    return res.ok ? "saved" : "failed"
  } catch {
    return "failed"
  }
}
