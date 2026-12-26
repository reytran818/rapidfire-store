/**
 * @jest-environment jsdom
 */
// A shopper on an iPhone leaves a page while the shop is asking for that page again. Safari ends the request, and Next then
// loaded the page they were leaving, over the one they had tapped (scripts/next-lost-request-patch.cjs). This runs the
// request code Next ships, with and without the build-time patch.
jest.mock("../check-env-variables", () => () => {}) // next.config.js runs it, and it ends the process without the shop's key
const fs = require("fs")
const path = require("path")
const { patchLostRequest, PAGE_REQUEST, MARKER } = require("../scripts/next-lost-request-patch.cjs")

const file = require.resolve("next/dist/client/components/router-reducer/fetch-server-response")
const esm = file.replace(`${path.sep}dist${path.sep}`, `${path.sep}dist${path.sep}esm${path.sep}`)
const shipped = fs.readFileSync(file, "utf8")
const PAGE = "http://shop.test/us/cart"
const cutOff = () => new TypeError("Load failed")
const answer = (body = "the page") => ({ ok: true, body, url: PAGE, redirected: false, headers: { get: (name) => (name === "content-type" ? "text/x-component" : null) } })

/** The request code from this source. Each request takes the next of `answers`: an error is a request that got none. */
function shop(source, ...answers) {
  return slowShop(source, 0, ...answers)
}
/** The same on a connection where every request needs `ms` milliseconds. The clock only moves by requests and waits. */
function slowShop(source, ms, ...answers) {
  const module = { exports: {} }
  const stubs = {
    "react-server-dom-webpack/client": { createFromReadableStream: async (body) => { if (body instanceof Error) throw body; return { b: "build", f: body } } },
    "../../app-build-id": { getAppBuildId: () => "build" },
    "../../flight-data-helpers": { normalizeFlightData: (data) => ({ data }), prepareFlightRouterStateForRequest: () => "" },
    "../../route-params": { urlToUrlWithoutFlightMarker: (url) => url },
    "./set-cache-busting-search-param": { setCacheBustingSearchParam: async () => {} },
    "./router-reducer-types": require("next/dist/client/components/router-reducer/router-reducer-types"),
    "../app-router-headers": require("next/dist/client/components/app-router-headers"),
  }
  const sent = [], waits = []
  let now = 0
  const fetch = async (url) => { sent.push(String(url)); now += ms; const next = answers.shift(); if (next instanceof Error) throw next; return next }
  const wait = (go, time) => { waits.push(time); now += time; go() }
  const live = { env: { NODE_ENV: "production" } }
  // eslint-disable-next-line no-new-func
  new Function("module", "exports", "require", "process", "fetch", "setTimeout", "Date", source)(module, module.exports, (id) => stubs[id] ?? {}, live, fetch, wait, { now: () => now })
  const ask = async (options) => (await module.exports.fetchServerResponse(new URL(PAGE), { flightRouterState: [], nextUrl: null, ...options })).flightData
  return { ask, sent, waits }
}
const IN_PLACE = { data: "the page" }
const patched = patchLostRequest(shipped)

beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}))
afterEach(() => { window.dispatchEvent(new Event("pageshow")); jest.restoreAllMocks() })

it.each([
  ["a refresh", {}],
  ["a page change", { prefetchKind: "temporary" }],
  // A tap on a link whose preload is under way gets the answer of that request, so a lost one loads the page as well.
  ["a preload", { prefetchKind: "auto" }],
  ["a full preload", { prefetchKind: "full" }],
])("%s that Safari cut off is asked for again, and no page is loaded over the next one", async (_what, options) => {
  // Safari refuses every request until the next page is there, so one more try is not enough.
  const { ask, sent, waits } = shop(patched, cutOff(), cutOff(), cutOff(), answer())
  await expect(ask(options)).resolves.toEqual(IN_PLACE)
  expect(sent).toHaveLength(4)
  expect(waits).toEqual([250, 500, 1000])
  expect(console.error).not.toHaveBeenCalled()
})

it("asks again when the answer stopped half way", async () => {
  await expect(shop(patched, answer(cutOff()), answer()).ask()).resolves.toEqual(IN_PLACE)
})

it("lets the browser load the page when nothing answers for eight seconds, as Next does at once", async () => {
  const { ask, sent, waits } = shop(patched, ...Array.from({ length: 6 }, cutOff))
  await expect(ask()).resolves.toBe(PAGE)
  expect(sent).toHaveLength(6)
  expect(waits).toEqual([250, 500, 1000, 2000, 4000])
})

it("a dead connection, where each request takes a minute to fail, costs one more try and not five", async () => {
  const { ask, sent } = slowShop(patched, 60000, cutOff(), cutOff(), answer())
  await expect(ask()).resolves.toBe(PAGE)
  expect(sent).toHaveLength(2)
})

it("a phone that is offline goes to the offline page at once", async () => {
  jest.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  const { ask, waits } = shop(patched, cutOff())
  await expect(ask()).resolves.toBe(PAGE)
  expect(waits).toEqual([])
})

it("a page that failed on the server is not asked for again", async () => {
  const { ask, sent } = shop(patched, answer(new Error("digest")))
  await expect(ask()).resolves.toBe(PAGE)
  expect(sent).toHaveLength(1)
})

it("preloads that wait for their next try hold up no page change", async () => {
  const { PromiseQueue } = require("next/dist/client/components/promise-queue")
  const queue = new PromiseQueue(5), page = jest.fn(async () => "the page")
  for (let i = 0; i < 5; i++) queue.enqueue(() => new Promise(() => {}))
  const tapped = queue.enqueue(page)
  expect(page).not.toHaveBeenCalled()
  // What Next does with every page change.
  expect(fs.readFileSync(require.resolve("next/dist/client/components/router-reducer/reducers/navigate-reducer"), "utf8")).toContain("prefetchQueue.bump(data)")
  queue.bump(tapped)
  await expect(tapped).resolves.toBe("the page")
})

it("a page that is gone asks for nothing more", async () => {
  const { ask, sent } = shop(patched, cutOff())
  window.dispatchEvent(new Event("pagehide"))
  await expect(ask()).resolves.toBe(PAGE)
  expect(sent).toHaveLength(1)
})

it("is still needed: Next loads the page at the first lost request", async () => {
  // When this fails after an upgrade, look at what Next does now: remove the patch, its loader and the rule in next.config.js.
  const { ask, sent } = shop(shipped, cutOff(), answer())
  await expect(ask()).resolves.toBe(PAGE)
  expect(sent).toHaveLength(1)
})

it("patches both builds Next ships, once, and refuses code it does not know", () => {
  for (const f of [file, esm]) {
    expect(PAGE_REQUEST.test(f)).toBe(true)
    const once = patchLostRequest(fs.readFileSync(f, "utf8"))
    expect(once.split(MARKER)).toHaveLength(2)
    expect(patchLostRequest(once)).toBe(once)
  }
  expect(() => patchLostRequest("async function fetchServerResponse(url, options) {}")).toThrow("found 0 place(s)")
  expect(() => patchLostRequest(shipped.replace("function fetchServerResponse", "function fetchPage"))).toThrow("Next changed")
})

it("is applied to the browser build", () => {
  const config = require("../next.config.js").webpack({ module: { rules: [] }, optimization: { splitChunks: { cacheGroups: {} } } }, { isServer: false, dev: false })
  const rule = config.module.rules.find((r) => r.test.source === PAGE_REQUEST.source)
  expect(require(rule.use[0].loader)(shipped)).toContain(MARKER)
})
