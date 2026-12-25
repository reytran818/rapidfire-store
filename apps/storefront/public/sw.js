/* Rapid Fire service worker. Hand-written, no dependencies.
 *
 * Why not Serwist/Workbox: the rules here are specific (never touch the bag,
 * checkout, account or payment, treat RSC payloads and a personal-state flag
 * specially) and Serwist's value is build-time precache manifests, which this
 * app does not need (Next's assets are content-hashed and cached on first use).
 * It also needs a webpack plugin, which does not run under `next dev --turbopack`.
 *
 * Caching rules (details in docs/app-feel.md):
 *   NETWORK ONLY   every non-GET (server actions, cart, checkout, payment, auth),
 *                  /cart /checkout /account /order /octopay /search, /api/*
 *                  (except /api/product-detail), and every cross-origin API call
 *                  (Medusa: carts, customers, payments, smart search, personal
 *                  recommendations). Not even cached on failure.
 *                  Visitor tracking is covered by these: the beacon is POST /api/vt (and
 *                  /api/vt/link), and the pixel scripts and requests are cross-origin.
 *   CACHE FIRST    /_next/static (content-hashed), fonts, brand and PWA icons, brand logos,
 *                  product images (same-origin and the image CDN, capped).
 *   NETWORK FIRST  EVERY catalog navigation (HTML document) and EVERY RSC request,
 *                  prefetch or not, personal or not (client navigations,
 *                  router.refresh() that reconciles the bag): NO timeout. A device
 *                  copy answers ONLY when the network fetch fails, so a slow but
 *                  online shopper always gets the live price; a 5xx is still a
 *                  network answer. The request is never aborted, so with no copy a
 *                  slow server is waited for instead of showing the offline page.
 *                  /api/product-detail (the product sheet's price and stock: a
 *                  displayed price must be a charged price) keeps a 3 s limit with
 *                  a copy marked stale. A product-detail copy
 *                  from the device is marked `x-rf-stale: 1` and the sheet
 *                  refetches it from the network (`x-rf-network: 1`).
 *   OFFLINE        a navigation that cannot be served gets /offline.html.
 *
 * Builds. The server stamps every response `x-rf-build: <build id>` and /sw.js is served
 * with the same id written into its body (app/api/sw, via a rewrite), so every deploy
 * is a byte-different worker and the browser's update check sees it. A page or data entry
 * is stored only when its stamp equals this worker's build, and read only when it still
 * does: the worker never serves an entry from another build. A new worker deletes every
 * other build's caches on activate, takes over (skipWaiting + clients.claim) and leaves
 * the open pages alone.
 */

// The server writes the build id over this token when it serves the worker. Unreplaced (a
// static copy, tests): fall back to ?v= from the registration URL, then "dev".
const EMBEDDED_BUILD = "__RF_BUILD_ID__"
const BUILD = /^__RF_/.test(EMBEDDED_BUILD)
  ? new URL(self.location.href).searchParams.get("v") || "dev"
  : EMBEDDED_BUILD
const BUILD_HEADER = "x-rf-build"
const SHELL = `rf-shell-${BUILD}`
const STATIC = `rf-static-${BUILD}`
const PAGES = `rf-pages-${BUILD}`
const DATA = `rf-data-${BUILD}`
// Not build-versioned: product photos and fonts do not change with a deploy.
const IMAGES = "rf-images-v1"
const STATE = "rf-state-v1"
const CURRENT = [SHELL, STATIC, PAGES, DATA, IMAGES, STATE]

const LIMITS = { [PAGES]: 40, [DATA]: 80, [IMAGES]: 120 }

const PRECACHE = [
  "/offline.html",
  "/brand/rapid-fire-wordmark-sm.webp",
  "/pwa/icon-192.png",
  "/pwa/icon-512.png",
]

// Hosts that serve product photos (the R2 public domain and the image CDN, passed
// in by the page as ?img=a,b). Usually no CORS headers: cached as opaque responses.
const IMAGE_HOST_LIST = (new URL(self.location.href).searchParams.get("img") || "cdn.rapidfirenow.com")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean)
const IMAGE_HOSTS = { test: (host) => IMAGE_HOST_LIST.includes(host.toLowerCase()) }

/** Overlay and tracking params that do not change the page HTML: dropped from cache keys. */
const IGNORED_PARAMS = ["product", "bag", "menu", "search", "address", "filters", "sw", "utm_source", "utm_medium", "utm_campaign", "source"]

const NEVER = /^\/(?:[a-z]{2}\/)?(?:cart|checkout|account|order|octopay|search|verify-account)(?:\/|$)/
const CATALOG = /^\/[a-z]{2}(?:\/(?:store|brands|categories|products|legal)(?:\/.*)?)?\/?$/

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      // The files must arrive to the last byte (if not, the browser installs again later), storing them may
      // fail: a phone that cannot store still needs the newest worker, and offline it only misses its offline
      // page. `fetch` is done when the answer begins, so without reading it a line that breaks halfway would
      // look like storage that fails.
      const files = await Promise.all(PRECACHE.map(async (path) => {
        const file = await fetch(path)
        if (!file.ok) throw new Error("a file of the offline page is missing")
        await file.clone().blob()
        return file
      }))
      await onDevice(SHELL, (cache) => Promise.all(files.map((file, i) => cache.put(PRECACHE[i], file))))
      await self.skipWaiting()
    })()
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await patiently(async () => {
        const names = await caches.keys()
        await Promise.all(names.filter((n) => !CURRENT.includes(n)).map((n) => caches.delete(n)))
      })
      // Open pages are left alone. A page whose scripts are gone repairs itself (src/lib/pwa/self-heal.ts); reloading
      // from here once threw shoppers out of checkout, because `client.url` is the address a page was first opened with.
      await self.clients.claim()
    })()
  )
})

// ---- personal state ------------------------------------------------------
// The page tells us whether this browser has a bag or a signed-in customer.
// Persisted in the Cache API (a service worker's memory is short-lived).
let personalMemo = null
const STATE_KEY = "/__rf_state"
// Bumped whenever the personal state flips. A page response that started before
// a flip must not be stored after it (it was rendered for the old state).
let generation = 0

async function isPersonal() {
  if (personalMemo !== null) return personalMemo
  try {
    const cache = await caches.open(STATE)
    const hit = await cache.match(STATE_KEY)
    personalMemo = hit ? (await hit.text()) === "1" : true // unknown = treat as personal
  } catch {
    personalMemo = true
  }
  return personalMemo
}

self.addEventListener("message", (event) => {
  const data = event.data
  if (!data) return
  if (data.type === "rf-fresh-query") {
    event.waitUntil(answerFreshQuery(event).catch(() => {}))
    return
  }
  if (data.type !== "rf-personal") return
  event.waitUntil(
    (async () => {
      const was = await isPersonal()
      personalMemo = !!data.value
      // The state flipped (a bag appeared or emptied, someone signed in or out):
      // pages cached under the old state would show the wrong bag or account.
      if (was !== personalMemo) {
        generation++
        await caches.delete(PAGES)
      }
      const cache = await caches.open(STATE)
      await cache.put(STATE_KEY, new Response(personalMemo ? "1" : "0"))
    })().catch(() => {})
  )
})

// ---- "the page you were given is older than the server's" ----------------
// DORMANT: no caller passes `report` to networkFirst today, so nothing is served
// from the device while online and these handlers never fire. Kept, not removed,
// in case a timed device-copy path is reintroduced.
// A navigation answered from the device is refreshed in the background. If the
// refreshed copy differs, every open page on that URL gets `rf-fresh`. The page
// that was just given the old copy usually has no listener yet (it is still
// hydrating), so the worker also remembers the outcome per window client and
// the page asks for it once it has mounted (`rf-fresh-query`).
//
// clientId -> Promise<string | null>: the URL when the refreshed copy differed.
const servedFromDevice = new Map()
const FRESH_KEY = "/__rf_fresh/"
const FRESH_KEEP = 20
const FRESH_WAIT_MS = 15000

function rememberServedFromDevice(clientId, outcome) {
  if (!clientId) return
  servedFromDevice.set(clientId, outcome)
  // Settled results are also written to the Cache API (below), so the map only
  // needs to bridge the refresh itself.
  outcome.finally(() => {
    setTimeout(() => {
      if (servedFromDevice.get(clientId) === outcome) servedFromDevice.delete(clientId)
    }, 60000)
  })
}

async function storeFresh(clientId, url) {
  if (!clientId) return
  const cache = await caches.open(STATE)
  await cache.put(FRESH_KEY + encodeURIComponent(clientId), new Response(url))
  // Pages that never asked (closed, no JavaScript): keep only the newest few.
  const keys = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith(FRESH_KEY))
  for (let i = 0; i < keys.length - FRESH_KEEP; i++) await cache.delete(keys[i])
}

async function answerFreshQuery(event) {
  const port = event.ports && event.ports[0]
  const clientId = event.source && event.source.id
  let url = null
  if (clientId) {
    const pending = servedFromDevice.get(clientId)
    if (pending) {
      url = await Promise.race([
        pending.catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), FRESH_WAIT_MS)),
      ])
      servedFromDevice.delete(clientId)
    }
    const cache = await caches.open(STATE)
    const key = FRESH_KEY + encodeURIComponent(clientId)
    const stored = await cache.match(key)
    if (stored) {
      url = url || (await stored.text())
      await cache.delete(key)
    }
  }
  if (port) port.postMessage({ type: "rf-fresh-answer", url })
}

// ---- helpers -------------------------------------------------------------
/** True when the response was stamped by the build this worker belongs to. */
function sameBuild(response) {
  return !!response && response.headers.get(BUILD_HEADER) === BUILD
}

/** A cached page/data entry, only if it is from this build (anything else is deleted, not served). */
async function readEntry(cache, key) {
  const hit = await cache.match(key, { ignoreVary: true })
  if (!hit) return undefined
  if (sameBuild(hit)) return hit
  await cache.delete(key, { ignoreVary: true }).catch(() => {})
  return undefined
}

function cacheKey(url) {
  const u = new URL(url.href)
  IGNORED_PARAMS.forEach((p) => u.searchParams.delete(p))
  u.searchParams.sort()
  u.hash = ""
  return new Request(u.href)
}

async function trim(name) {
  const max = LIMITS[name]
  if (!max) return
  const cache = await caches.open(name)
  const keys = await cache.keys()
  // Oldest first: cache.keys() is in insertion order.
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i])
}

async function put(name, key, response, gen) {
  if (gen !== undefined && gen !== generation) return
  // Only whole, successful, non-redirected responses (a redirected response
  // cannot answer a navigation) and never anything that asks not to be stored
  // for being private to a user.
  if (!response || response.status !== 200 || response.redirected) return
  // Pages and data are stored only when they came from this worker's own build. A response
  // from a newer build means a deploy happened: look for the new worker instead.
  if ((name === PAGES || name === DATA) && !sameBuild(response)) {
    if (response.headers.get(BUILD_HEADER)) void self.registration?.update().catch(() => {})
    return
  }
  const cc = response.headers.get("cache-control") || ""
  if (/\bprivate\b/.test(cc) && name !== PAGES) return
  const cache = await caches.open(name)
  await cache.put(key, response)
  void trim(name).catch(() => {})
}

// Only the provider's reserved reconciliation version is bookkeeping. Keep
// every other prop and rendered byte, including price, stock and membership.
// Flight props are plain JSON in RSC and escaped once inside HTML scripts.
function commerceContent(text) {
  return text.replace(
    /((?:\\?")version(?:\\?")\s*:\s*(?:\\?"))rf-reconcile:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?=\\?")/g,
    "$1rf-reconcile:request"
  )
}

/**
 * Compares the copy a page was given with the network's. When they differ,
 * open pages on `report.url` are told (`rf-fresh`) and the outcome is kept for
 * the window client that was given the old copy (`report.clientId`).
 * Resolves to the URL when the copies differ, else null.
 */
async function notifyIfChanged(before, after, report) {
  try {
    const [a, b] = await Promise.all([before.text(), after.text()])
    if (commerceContent(a) === commerceContent(b)) return null
    await storeFresh(report.clientId, report.url).catch(() => {})
    const clients = await self.clients.matchAll({ type: "window" })
    clients.forEach((c) => c.postMessage({ type: "rf-fresh", url: report.url }))
    return report.url
  } catch {
    // comparing is best effort
    return null
  }
}

async function offlineResponse() {
  const page = await patiently(() => caches.match("/offline.html"))
  return page || new Response("You are offline.", { status: 503, headers: { "content-type": "text/plain" } })
}

/** A copy from the device, marked so the page knows it may be behind the server. */
function markStale(response) {
  const headers = new Headers(response.headers)
  headers.set("x-rf-stale", "1")
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/**
 * Everything a shopper waits for goes to the device's storage through this. Storage that is full,
 * blocked, broken, being deleted at this moment or silent for STORAGE_WAIT_MS counts as empty: it
 * must never turn a working network into the offline page, or into a page that does not come.
 */
const STORAGE_WAIT_MS = 2000
async function patiently(work) {
  try {
    return await Promise.race([work(), new Promise((resolve) => setTimeout(resolve, STORAGE_WAIT_MS))])
  } catch {
    return undefined
  }
}
const onDevice = (name, use) => patiently(async () => use(await caches.open(name)))

/** Cache first for immutable things; on a miss fetch, store, return. */
async function cacheFirst(request, name) {
  const hit = await onDevice(name, (cache) => cache.match(request, { ignoreVary: true }))
  if (hit) return hit
  const response = await fetch(request)
  if (response.ok) void put(name, request, response.clone()).catch(() => {})
  return response
}

/**
 * Stores a good network response and, when `report` is given and the cache held
 * an older copy, tells the page if they differ. Resolves to notifyIfChanged's
 * result (null when nothing was compared).
 */
function storeAndCompare(name, key, response, gen, report) {
  if (!response.ok || response.redirected || (gen !== undefined && gen !== generation)) {
    return Promise.resolve(null)
  }
  // Clone now, before the caller hands `response` to the page (its body can
  // only be cloned while unread).
  const copy = response.clone()
  const compare = report ? response.clone() : null
  return (async () => {
    const cache = await caches.open(name)
    const before = compare ? await cache.match(key, { ignoreVary: true }) : undefined
    await put(name, key, copy, gen)
    return before ? notifyIfChanged(before, compare, report) : null
  })()
}

/**
 * Network first. The cached copy answers when the network fails, or when it
 * takes longer than `ms` AND a cached copy exists. With nothing cached the
 * request is simply waited for (a slow server is not an offline one). The
 * network request is never aborted: when the cached copy answered first, the
 * response still refreshes the cache and, with `report`, tells the page when it
 * differs. `stale` marks a cached answer with `x-rf-stale: 1`.
 */
async function networkFirst(event, request, key, name, ms, gen, options = {}) {
  const network = fetch(request)
  network.catch(() => {}) // handled below; avoids an unhandled rejection while the cache is read
  const hit = await onDevice(name, (cache) => readEntry(cache, key))
  if (!hit) {
    const response = await network
    void storeAndCompare(name, key, response, gen, null).catch(() => {})
    return response
  }
  const fromDevice = () => (options.stale ? markStale(hit) : hit)
  return new Promise((resolve) => {
    let answered = false
    // ms null: no timeout, the device copy answers only when the network fails.
    const timer =
      ms === null
        ? null
        : setTimeout(() => {
            answered = true
            resolve(fromDevice())
          }, ms)
    const settled = network.then(
      (response) => {
        if (timer !== null) clearTimeout(timer)
        if (!answered) {
          answered = true
          const stored = storeAndCompare(name, key, response, gen, null)
          resolve(response)
          return stored
        }
        // The page already has the cached copy: refresh it and say if it moved.
        return storeAndCompare(name, key, response, gen, options.report || null)
      },
      () => {
        if (timer !== null) clearTimeout(timer)
        if (!answered) {
          answered = true
          resolve(fromDevice())
        }
        return null
      }
    )
    const outcome = settled.catch(() => null)
    event.waitUntil(outcome)
    if (options.report) {
      // Only meaningful when the cached copy answered (the timer or a failure);
      // otherwise the outcome is null and the page's query gets "nothing new".
      rememberServedFromDevice(options.report.clientId, outcome)
    }
  })
}

// ---- routing --------------------------------------------------------------
self.addEventListener("fetch", (event) => {
  const request = event.request
  // Everything that changes state (and every server action, which is a POST)
  // goes straight to the network.
  if (request.method !== "GET") return

  const url = new URL(request.url)

  if (url.origin !== self.location.origin) {
    // Product photos from the image CDN. Every other cross-origin request (the
    // Medusa API: cart, customers, payment, smart search, personal rails) is
    // not handled here, so it is network only.
    if (IMAGE_HOSTS.test(url.hostname) && request.destination === "image") {
      event.respondWith(cacheFirstImage(request))
    }
    return
  }

  const path = url.pathname

  if (path === "/sw.js" || path === "/offline.html") return
  if (path.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request, STATIC))
    return
  }
  // brand-logos/ URLs are versioned (?v=), so a cached copy is never stale.
  if (path.startsWith("/_next/image") || /^\/(?:brand|brand-logos|pwa)\//.test(path)) {
    event.respondWith(cacheFirst(request, path.startsWith("/_next/image") ? IMAGES : SHELL))
    return
  }
  if (path.startsWith("/api/")) {
    if (path.startsWith("/api/product-detail/")) {
      event.respondWith(productDetail(event, request, url))
    }
    return
  }
  if (NEVER.test(path)) {
    if (request.mode === "navigate") {
      event.respondWith(fetch(request).catch(offlineResponse))
    }
    return
  }

  const isRsc = request.headers.get("rsc") === "1"
  if (!CATALOG.test(path) || (request.mode !== "navigate" && !isRsc)) return

  if (request.mode === "navigate") {
    event.respondWith(navigate(event, request, url))
  } else {
    event.respondWith(rsc(event, request))
  }
})

async function cacheFirstImage(request) {
  const copy = () => onDevice(IMAGES, (cache) => cache.match(request))
  const hit = await copy()
  if (hit) return hit
  try {
    const response = await fetch(request)
    // Opaque (no-CORS) responses have status 0 and cannot be inspected; keep them anyway.
    if (response.ok || response.type === "opaque") {
      const fresh = response.clone()
      void onDevice(IMAGES, (cache) => cache.put(request, fresh)).then(() => trim(IMAGES)).catch(() => {})
    }
    return response
  } catch (error) {
    const stale = await copy()
    if (stale) return stale
    throw error
  }
}

async function navigate(event, request, url) {
  // Never the device copy first, personal or not: see "Builds" above. No timeout: the copy
  // answers only when the network fetch fails, so a slow but online shopper gets the live page.
  try {
    return await networkFirst(event, request, cacheKey(url), PAGES, null, generation)
  } catch {
    return offlineResponse()
  }
}

async function rsc(event, request) {
  const key = new Request(request.url) // the _rsc hash in the URL already encodes the router state
  const gen = generation
  // Every RSC request (prefetch or not) is network first with no timeout: the device copy
  // answers only when the fetch fails (offline), so a catalog price is never shown from an
  // older copy while online.
  return networkFirst(event, request, key, PAGES, null, gen)
}

/**
 * The product sheet's JSON (price, stock). Network first: the copy on the
 * device answers only when the network fails or takes over 3 s, marked
 * `x-rf-stale: 1` so the sheet refetches it. `x-rf-network: 1` (that refetch)
 * never gets a cached copy.
 */
async function productDetail(event, request, url) {
  const key = cacheKey(url)
  if (request.headers.get("x-rf-network") === "1") {
    const response = await fetch(request)
    void storeAndCompare(DATA, key, response, undefined, null).catch(() => {})
    return response
  }
  return networkFirst(event, request, key, DATA, 3000, undefined, { stale: true })
}
