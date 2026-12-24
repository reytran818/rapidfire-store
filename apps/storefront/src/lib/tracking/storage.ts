// Small, failure-proof helpers for the visitor id, the session and the
// consent flags. Storage can be missing (private mode, blocked cookies), so
// every read and write is wrapped.

export const VISITOR_COOKIE = "rf_vid"
const VISITOR_KEY = "rf:vid"
const SESSION_KEY = "rf:sid"
const FP_KEY = "rf:fp"
const VISITOR_MAX_AGE = 60 * 60 * 24 * 180
const SESSION_IDLE_MS = 30 * 60_000

const local = (): Storage | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}
const session = (): Storage | null => {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export const randomHex = (bytes: number): string => {
  const a = new Uint8Array(bytes)
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("")
}

export function readCookie(name: string): string | null {
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`))
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null
}

export function writeCookie(name: string, value: string, maxAge: number) {
  const secure = window.location.protocol === "https:" ? "; Secure" : ""
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`
}

const HEX32 = /^[a-f0-9]{32}$/

/** The first-party visitor id: a random 32 hex string kept in a cookie and in localStorage. */
export function getVisitorId(): string {
  const existing = [readCookie(VISITOR_COOKIE), local()?.getItem(VISITOR_KEY)].find((v) => v && HEX32.test(v))
  const id = existing ?? randomHex(16)
  try {
    local()?.setItem(VISITOR_KEY, id)
    writeCookie(VISITOR_COOKIE, id, VISITOR_MAX_AGE)
  } catch {
    // keep going with the in-memory id
  }
  return id
}

/** The current session id; a new one starts after 30 minutes without activity. */
export function touchSession(now = Date.now()): { id: string; isNew: boolean } {
  const store = session()
  try {
    const raw = store?.getItem(SESSION_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { id?: string; last?: number }
      if (parsed.id && typeof parsed.last === "number" && now - parsed.last < SESSION_IDLE_MS) {
        store?.setItem(SESSION_KEY, JSON.stringify({ id: parsed.id, last: now }))
        return { id: parsed.id, isNew: false }
      }
    }
  } catch {
    // fall through to a fresh session
  }
  const id = randomHex(10)
  try {
    store?.setItem(SESSION_KEY, JSON.stringify({ id, last: now }))
  } catch {
    // memory only
  }
  return { id, isNew: true }
}

export const cachedFingerprint = (): string | null => {
  try {
    const v = session()?.getItem(FP_KEY)
    return v && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : null
  } catch {
    return null
  }
}
export const cacheFingerprint = (id: string) => {
  try {
    session()?.setItem(FP_KEY, id)
  } catch {
    // ignore
  }
}
export const clearFingerprint = () => {
  try {
    session()?.removeItem(FP_KEY)
  } catch {
    // ignore
  }
}
