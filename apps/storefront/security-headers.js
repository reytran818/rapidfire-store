// Security response headers for the storefront (required by next.config.js, unit tested).
//
// CSP_MODE (server env, read when `next start` / `next build` loads next.config.js):
//   report-only  (default in production) Content-Security-Policy-Report-Only: violations are POSTed to
//                /api/csp-report (logged), nothing is blocked
//   enforce      Content-Security-Policy: violations are blocked (and also reported)
//   off          no CSP header (the default in development, where Next's HMR needs eval and websockets)
//
// The policy lists exactly the origins this store uses:
//   - the Medusa backend (NEXT_PUBLIC_MEDUSA_BACKEND_URL): API calls from the browser, product images
//   - image hosts: the R2 / S3 public host (MEDUSA_CLOUD_S3_HOSTNAME), cdn.rapidfirenow.com, CSP_IMG_HOSTS
//   - the OctoSwitch hosted checkout (OCTOPAY_HOSTED_ORIGIN), only as a form-action target: the card page opens by
//     a full navigation, which CSP does not restrict, so it is not otherwise listed
//   - a pixel host ONLY when TRACKING_ENABLED=true AND that pixel's id is set (GA4, Meta, TikTok, Clarity), parsed
//     with the same shapes as src/lib/tracking/config.ts, so tracking off or an unset id adds nothing
// Inline scripts are allowed ('unsafe-inline') because Next's hydration data and the two boot scripts in the root
// layout are inline and pages are rendered per request (a nonce would need middleware on every page and would block
// the edge cache the catalog is meant to have). 'unsafe-eval' is never allowed in production.
//
// Nginx equivalents (for the static files nginx serves itself) are in CLAUDE.md "Security headers".

const idOk = (value, pattern) => {
  const v = (value || "").trim()
  return v && pattern.test(v) ? v : null
}

// Same switch as src/lib/tracking/config.ts: TRACKING_ENABLED (or its public spelling) exactly "true".
const trackingEnabled = (env) => (env.TRACKING_ENABLED ?? env.NEXT_PUBLIC_TRACKING_ENABLED ?? "").trim().toLowerCase() === "true"

// A pixel's id counts only with tracking on: the engine loads no pixel and no Clarity otherwise, so no host is allowed.
function pixelIds(env) {
  const on = trackingEnabled(env)
  return {
    ga4: on ? idOk(env.NEXT_PUBLIC_GA4_ID, /^G-[A-Z0-9]{4,16}$/) : null,
    meta: on ? idOk(env.NEXT_PUBLIC_META_PIXEL_ID, /^\d{5,20}$/) : null,
    tiktok: on ? idOk(env.NEXT_PUBLIC_TIKTOK_PIXEL_ID, /^[A-Z0-9]{8,32}$/) : null,
    clarity: on ? idOk(env.NEXT_PUBLIC_CLARITY_ID, /^[a-z0-9]{6,16}$/) : null,
  }
}

const originOf = (value) => {
  try {
    const u = new URL((value || "").trim())
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null
  } catch {
    return null
  }
}

/** A hostname becomes https://host; a full origin stays as is. Anything else is dropped. */
const asSource = (value) => {
  const v = (value || "").trim()
  if (!v) return null
  if (/^https?:\/\//i.test(v)) return originOf(v)
  return /^[a-z0-9.*-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(v) ? `https://${v}` : null
}

const list = (value) =>
  (value || "")
    .split(",")
    .map(asSource)
    .filter(Boolean)

const uniq = (items) => [...new Set(items.filter(Boolean))]

function cspMode(env = process.env) {
  const raw = (env.CSP_MODE || "").trim().toLowerCase()
  if (raw === "enforce" || raw === "report-only" || raw === "off") return raw
  return env.NODE_ENV === "production" ? "report-only" : "off"
}

function cspDirectives(env = process.env) {
  const dev = env.NODE_ENV !== "production"
  const ids = pixelIds(env)
  const backend = originOf(env.NEXT_PUBLIC_MEDUSA_BACKEND_URL)
  const imgHosts = uniq([
    backend,
    asSource(env.MEDUSA_CLOUD_S3_HOSTNAME),
    "https://cdn.rapidfirenow.com",
    ...list(env.CSP_IMG_HOSTS),
  ])
  const script = []
  const connect = []
  const img = []
  if (ids.ga4) {
    script.push("https://www.googletagmanager.com")
    connect.push(
      "https://www.google-analytics.com",
      "https://*.google-analytics.com",
      "https://*.analytics.google.com",
      "https://www.googletagmanager.com"
    )
    img.push("https://www.google-analytics.com", "https://www.googletagmanager.com")
  }
  if (ids.meta) {
    script.push("https://connect.facebook.net")
    connect.push("https://www.facebook.com", "https://connect.facebook.net")
    img.push("https://www.facebook.com")
  }
  if (ids.tiktok) {
    script.push("https://analytics.tiktok.com")
    connect.push("https://analytics.tiktok.com", "https://analytics-ipv6.tiktokw.us")
    img.push("https://analytics.tiktok.com")
  }
  if (ids.clarity) {
    script.push("https://www.clarity.ms", "https://scripts.clarity.ms")
    connect.push("https://*.clarity.ms", "https://c.bing.com")
    img.push("https://*.clarity.ms", "https://c.bing.com")
  }
  const d = {
    "default-src": ["'self'"],
    "script-src": uniq(["'self'", "'unsafe-inline'", dev ? "'unsafe-eval'" : null, ...script]),
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": uniq(["'self'", "data:", "blob:", ...imgHosts, ...img]),
    "font-src": ["'self'", "data:"],
    "connect-src": uniq(["'self'", backend, ...connect, ...list(env.CSP_CONNECT_HOSTS), dev ? "ws:" : null]),
    "media-src": ["'self'"],
    "worker-src": ["'self'"],
    "manifest-src": ["'self'"],
    "frame-src": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": uniq(["'self'", originOf(env.OCTOPAY_HOSTED_ORIGIN)]),
    "frame-ancestors": ["'none'"],
  }
  return d
}

function buildCsp(env = process.env) {
  const d = cspDirectives(env)
  const parts = Object.entries(d).map(([name, values]) => `${name} ${values.join(" ")}`)
  // Only when the policy is enforced: in a report-only policy browsers ignore it and log an error on every page.
  if (cspMode(env) === "enforce" && (env.NEXT_PUBLIC_BASE_URL || "").trim().startsWith("https://")) parts.push("upgrade-insecure-requests")
  parts.push("report-uri /api/csp-report")
  return parts.join("; ")
}

/** Headers for every response. CSP is added per mode; the rest are unconditional. */
function securityHeaders(env = process.env) {
  const mode = cspMode(env)
  const headers = [
    { key: "Strict-Transport-Security", value: "max-age=31536000" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Only features Chrome 159 still knows: browsing-topics and interest-cohort are gone, so naming them logged an error on every page and
    // switched nothing off (checked 2026-12-30 with Chrome 159 over CDP). Add a feature back only after the same check.
    {
      key: "Permissions-Policy",
      value:
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), accelerometer=(), gyroscope=(), magnetometer=()",
    },
    // allow-popups keeps a payment or sign-in window we open able to talk back; the opener is still isolated.
    { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
    // Older browsers that predate CSP frame-ancestors.
    { key: "X-Frame-Options", value: "DENY" },
  ]
  if (mode === "enforce") headers.push({ key: "Content-Security-Policy", value: buildCsp(env) })
  if (mode === "report-only") headers.push({ key: "Content-Security-Policy-Report-Only", value: buildCsp(env) })
  return headers
}

module.exports = { cspMode, cspDirectives, buildCsp, securityHeaders, pixelIds }
