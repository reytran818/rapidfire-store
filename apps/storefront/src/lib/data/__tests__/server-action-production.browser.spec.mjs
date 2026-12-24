// Run with next start and the lane's Chrome. No account or payment is created.
// A failed login must show the returned error through the production action protocol.
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"

const args = process.argv.slice(2)
const output = args[args.indexOf("--out") + 1]
const build = args[args.indexOf("--build") + 1]
assert(args.includes("--out") && output, "Pass --out with the lane artifact directory")
assert(!path.resolve(output).startsWith(path.resolve(".") + path.sep), "Artifacts must stay outside the repository")
assert(args.includes("--build") && /^apps\/storefront\/\.next-[a-z0-9-]+$/.test(build), "Pass --build with the private production build directory")
const buildId = (await fs.readFile(path.join(build, "BUILD_ID"), "utf8")).trim()
const storefrontPort = process.env.LANE_STOREFRONT_PORT
const chromePort = process.env.LANE_CHROME_PORT
assert(/^12\d{3}$/.test(storefrontPort ?? ""), "Set LANE_STOREFRONT_PORT to the assigned lane port")
assert(/^12\d{3}$/.test(chromePort ?? ""), "Set LANE_CHROME_PORT to the assigned lane port")
const origin = `http://127.0.0.1:${storefrontPort}`
const version = await (await fetch(`http://127.0.0.1:${chromePort}/json/version`)).json()
const socket = new WebSocket(version.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true })
  socket.addEventListener("error", reject, { once: true })
})
const browserErrors = []
const pending = new Map()
let id = 0
let sessionId
socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data)
  if (message.method === "Runtime.exceptionThrown") browserErrors.push("runtime exception")
  if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) browserErrors.push(`console ${message.params.type}`)
  if (message.method === "Network.loadingFailed" && message.params.errorText !== "net::ERR_ABORTED") browserErrors.push(`request failed: ${message.params.errorText}`)
  if (message.method === "Network.responseReceived" && message.params.response.status >= 400) browserErrors.push(`HTTP ${message.params.response.status}`)
  const request = pending.get(message.id)
  if (!request) return
  pending.delete(message.id)
  if (message.error) request.reject(new Error(message.error.message))
  else request.resolve(message.result)
})
const send = (method, params = {}, session = sessionId) => new Promise((resolve, reject) => {
  const requestId = ++id
  pending.set(requestId, { resolve, reject })
  socket.send(JSON.stringify({ id: requestId, method, params, ...(session ? { sessionId: session } : {}) }))
})
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
  assert(!result.exceptionDetails, result.exceptionDetails?.text)
  return result.result.value
}
const waitFor = async (expression) => {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await evaluate(expression)
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error("Production action did not produce its expected visible state")
}
const goToLogin = async () => {
  const navigation = await send("Page.navigate", { url: `${origin}/us/account` })
  assert(!navigation.errorText, navigation.errorText)
  await waitFor('document.readyState !== "loading" && document.querySelector("[data-testid=email-input]")?.getClientRects().length')
}
const results = []
try {
  await fs.mkdir(output, { recursive: true })
  for (const width of [375, 1440]) {
    for (const theme of ["light", "dark"]) {
      const { browserContextId } = await send("Target.createBrowserContext", {}, null)
      try {
        const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId }, null)
        sessionId = (await send("Target.attachToTarget", { targetId, flatten: true }, null)).sessionId
        await send("Page.enable")
        await send("Runtime.enable")
        await send("Network.enable")
        await send("Network.setBypassServiceWorker", { bypass: true })
        await send("Network.setCookie", { name: "rf_age_ok", value: "1", url: origin })
        await send("Emulation.setDeviceMetricsOverride", { width, height: width === 375 ? 812 : 900, deviceScaleFactor: 1, mobile: width === 375 })
        await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })
        if (theme === "dark") {
          await send("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("rf_theme", "dark")' })
        }
        const errorsBefore = browserErrors.length
        await goToLogin()
        assert.equal(await evaluate("getComputedStyle(document.documentElement).colorScheme"), theme,
          theme === "light" ? "First visit is light on a dark device" : "Saved dark applies on load")
        const response = await evaluate('fetch(location.href).then(r => ({status:r.status, build:r.headers.get("x-rf-build")}))')
        assert.equal(response.status, 200)
        assert.equal(response.build, buildId, "The served build must match the completed production build")
        assert(!await evaluate('!!document.querySelector(\'script[src*="webpack-hmr"]\')'), "Use next start, not next dev")
        await evaluate(`(() => {
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
          for (const [name, value] of [["email", "action-regression@example.com"], ["password", "invalid-regression-password"]]) {
            const input = document.querySelector('[name="' + name + '"]')
            set.call(input, value)
            input.dispatchEvent(new Event("input", { bubbles: true }))
          }
          document.querySelector('[data-testid="sign-in-button"]').click()
        })()`)
        const message = await waitFor('document.querySelector("[data-testid=login-error-message]")?.innerText.trim()')
        assert(!/server components render|digest|omitted in production|unexpected error/i.test(message), message)
        assert(/invalid|incorrect|something went wrong.*try again/i.test(message), message)
        await evaluate(await fs.readFile("node_modules/axe-core/axe.min.js", "utf8"))
        const violations = await evaluate(`axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }
        }).then(r => r.violations.map(v => ({id:v.id, nodes:v.nodes.map(n => n.target)})))`)
        const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })
        await fs.writeFile(path.join(output, `login-failure-${width}-${theme}.png`), Buffer.from(shot.data, "base64"))
        results.push({ width, theme, message, violations, browserErrors: browserErrors.slice(errorsBefore) })
      } finally {
        await send("Target.disposeBrowserContext", { browserContextId }, null)
        sessionId = undefined
      }
    }
  }
} finally {
  await fs.writeFile(path.join(output, "production-actions.json"), JSON.stringify(results, null, 2))
  socket.close()
}
assert.deepEqual(browserErrors, [], "Browser console and requests must stay clean")
assert.deepEqual(results.flatMap(result => result.violations), [], "All four states must pass axe")
console.log("Production action regression: 4 states, returned error visible, axe zero")
