import { cacheFingerprint, cachedFingerprint } from "./storage"

// FingerprintJS (open source, MIT). Its own chunk: imported dynamically, after
// first paint and the age gate, and never when the fingerprint is off or the
// shopper opted out. `monitoring: false` stops its anonymous usage ping, so the
// library makes no network request of its own. The id is a hash of browser and
// device traits and is sent to our own backend only.

export async function getDeviceFingerprint(): Promise<string | null> {
  const cached = cachedFingerprint()
  if (cached) return cached
  try {
    const FingerprintJS = await import("@fingerprintjs/fingerprintjs")
    const agent = await FingerprintJS.load({ monitoring: false })
    const { visitorId } = await agent.get()
    if (/^[A-Za-z0-9_-]{8,64}$/.test(visitorId)) {
      cacheFingerprint(visitorId)
      return visitorId
    }
  } catch {
    // Unsupported browser or blocked: no fingerprint, tracking carries on without it.
  }
  return null
}
