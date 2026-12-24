import { spawn } from "node:child_process"
import { checkCatalogHeadings } from "./check-catalog-headings.mjs"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { createServer, request as httpRequest } from "node:http"
import { Readable } from "node:stream"
import nextEnv from "@next/env"
import canonicalHostConfig from "../src/lib/redirects/canonical-host.js"

// Include file-like handles: collections are public pages, not static assets.
export const collectionRedirects = Object.fromEntries(
  ["example", "example.v2", "example%2ev2", "example%2Ev2", "example.svg", "example%2Fv2", "example%2fv2.svg", "example%2Fv2%2Esvg", "%2Fexample", "example%2F", "example%2Fv2%2Fv3.svg", "example%5Cv2.svg", "example%252Fv2.svg"].flatMap((handle) =>
    ["/collections/", "/us/collections/", "/US/collections/", "/us/%63ollections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/", "/usa/%63ollections/", "/%75sa/collections/"].flatMap((prefix) =>
      ["", "/"].map((suffix) => [`${prefix}${handle}${suffix}`, "/us/store"])))
)

function assertLaneUrl(url) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^12\d{3}$/.test(url.port) || url.protocol !== "http:" || url.username || url.password) throw new Error("Use a loopback HTTP origin on a lane port (12000-12999)")
}

export async function assertStorefrontPortAvailable(origin) {
  const url = new URL(origin)
  assertLaneUrl(url)
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once("error", reject)
    probe.listen(Number(url.port), "127.0.0.1", resolve)
  })
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
}

// Node fetch can discard Host overrides. HTTP transport preserves the canonical Host
// while connecting only to loopback, and never follows redirects automatically.
function requestLoopback(url, { method = "GET", headers, signal } = {}) {
  const target = new URL(url)
  assertLaneUrl(target)
  return new Promise((resolve, reject) => {
    const request = httpRequest(target, { method, headers, signal }, (response) => {
      const responseHeaders = new Headers()
      for (let i = 0; i < response.rawHeaders.length; i += 2) {
        responseHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1])
      }
      const noBody = method === "HEAD" || [204, 205, 304].includes(response.statusCode)
      if (noBody) response.resume()
      resolve(new Response(noBody ? null : Readable.toWeb(response), { status: response.statusCode, headers: responseHeaders }))
    })
    request.once("error", reject)
    request.end()
  })
}

export async function walkRedirectMap(redirects, origin, request = requestLoopback, canonicalHost) {
  const base = new URL(origin)
  assertLaneUrl(base)
  const canonical = canonicalHostConfig.canonicalHostname(canonicalHost)
  const expectedOrigin = canonical ? `https://${canonical}` : base.origin
  const failures = []
  const destinations = new Map()
  const destinationUrls = new Set()
  const entries = Object.entries(redirects).sort(([a], [b]) => a.localeCompare(b))
  // Validate the entire map before making requests, including URL parser backslash handling.
  for (const entry of entries) {
    for (const value of entry) {
      if (typeof value !== "string" || !/^\/(?!\/)/.test(value)) throw new Error("Unsafe redirect map path")
      const parsed = new URL(value, base)
      if (parsed.origin !== base.origin || parsed.pathname.startsWith("//")) throw new Error("Unsafe redirect map path")
    }
  }
  for (const [from, to] of entries) {
    for (const method of ["GET", "HEAD"]) {
      try {
        const source = new URL(from, base)
        const first = await request(source, { method, redirect: "manual", signal: AbortSignal.timeout(120000) })
        const location = first.headers.get("location")
        await first.body?.cancel()
        if (![301, 308].includes(first.status) || !location) throw new Error(`expected 301/308, got ${first.status}`)
        const target = new URL(location, base)
        const expected = new URL(to, expectedOrigin)
        if (target.href !== expected.href) throw new Error("first hop has the wrong destination")
        destinationUrls.add(target.href)
        const key = `${method} ${target.href}`
        if (!destinations.has(key)) {
          // Compare the real Location, but route the destination check only through the lane.
          const localTarget = new URL(base.origin)
          localTarget.pathname = target.pathname
          localTarget.search = target.search
          const final = await request(localTarget, { method, redirect: "manual", ...(canonical ? { headers: { host: canonical } } : {}), signal: AbortSignal.timeout(120000) })
          const html = await final.text()
          const streamedRedirect = html.includes("NEXT_REDIRECT;") || /<meta\b[^>]*http-equiv=["']?refresh\b/i.test(html)
          const pageContent = method === "HEAD" || /<h1\b[^>]*>[\s\S]*?\S[\s\S]*?<\/h1>/i.test(html)
          const valid = final.status === 200 && !final.headers.has("location") && !streamedRedirect && !html.includes("NEXT_HTTP_ERROR_FALLBACK;404") && pageContent
          destinations.set(key, valid ? null : `destination is ${final.status}${final.headers.has("location") || streamedRedirect ? " with another redirect" : " or a not-found page"}`)
        }
        const failure = destinations.get(key)
        if (failure) throw new Error(failure)
      } catch (error) {
        failures.push({ from, error: `${method}: ${error.message}` })
      }
    }
  }
  return { checked: entries.length, destinations: destinationUrls.size, failures }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const origin = process.argv[2]
  if (!origin) throw new Error("Usage: node scripts/verify-old-site-redirects.mjs http://localhost:<lane-port> [--built <dist-dir>]")
  const app = fileURLToPath(new URL("..", import.meta.url))
  // Match Next's env-file precedence without printing configuration or secret values.
  nextEnv.loadEnvConfig(app)
  const canonicalHost = process.env.CANONICAL_HOST
  const canonical = canonicalHostConfig.canonicalHostname(canonicalHost)
  // Validate before starting a server or making any request.
  await walkRedirectMap({}, origin, requestLoopback, canonicalHost)
  const built = process.argv[3] === "--built" ? process.argv[4] : undefined
  let server
  const stopServer = async () => {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = new Promise((resolve) => server.once("exit", resolve))
      server.kill("SIGTERM")
      const killTimer = setTimeout(() => server.kill("SIGKILL"), 5000)
      await exited
      clearTimeout(killTimer)
    }
  }
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
      await stopServer()
      process.exit(130)
    })
  }
  try {
    if (built) {
      const port = new URL(origin).port
      if (process.env.LANE_STOREFRONT_PORT && process.env.LANE_STOREFRONT_PORT !== port) throw new Error("Redirect walker must use this lane's storefront port")
      await assertStorefrontPortAvailable(origin)
      server = spawn(process.env.LANE_STOREFRONT_PORT ? "lane-dev" : process.execPath,
        process.env.LANE_STOREFRONT_PORT ? ["storefront", "start"] : ["../../node_modules/next/dist/bin/next", "start", "-p", port, "-H", "127.0.0.1"], {
          cwd: app,
          env: { ...process.env, NEXT_DIST_DIR: built, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ./scripts/one-react.cjs` },
          stdio: ["ignore", "ignore", "inherit"],
        })
      let ready = false
      let startError
      server.on("error", (error) => { startError = error })
      for (let attempt = 0; attempt < 60; attempt++) {
        if (startError) throw startError
        if (server.exitCode !== null) throw new Error("Verification storefront exited before readiness")
        try {
          const response = await requestLoopback(new URL("/robots.txt", origin), { redirect: "manual", ...(canonical ? { headers: { host: canonical } } : {}), signal: AbortSignal.timeout(1000) })
          await response.body?.cancel()
          if (response.ok) { ready = true; break }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      if (!ready) throw new Error("Verification storefront did not become ready")
    }
    const redirects = JSON.parse(await readFile(new URL("../src/lib/redirects/generated/redirects.json", import.meta.url), "utf8"))
    let requests = 0
    let headingFailure = false
    const request = async (url, options) => {
      const response = await requestLoopback(url, options)
      if (++requests % 100 === 0) console.log(`old-site walk progress: ${requests} requests`)
      return response
    }
    const result = await walkRedirectMap(redirects, origin, request, canonicalHost)
    console.log(`old-site walk: ${result.checked} redirects, ${result.destinations} destinations, ${result.failures.length} failures (GET and HEAD)`)
    const collections = await walkRedirectMap(collectionRedirects, origin, request, canonicalHost)
    console.log(`collection walk: ${collections.checked} URLs, ${collections.failures.length} failures (GET and HEAD)`)
    if (built) {
      // The gate's built storefront is up here: every catalog route must serve exactly one page h1.
      try {
        console.log(`catalog headings: ${await checkCatalogHeadings(origin)} routes, one page h1 each`)
      } catch (error) {
        console.error(`catalog headings: ${error.message}`)
        headingFailure = true
      }
    }
    for (const failure of [...result.failures, ...collections.failures]) console.error(`${failure.from}: ${failure.error}`)
    process.exitCode = result.failures.length || collections.failures.length || headingFailure ? 1 : 0
  } finally {
    await stopServer()
  }
}
