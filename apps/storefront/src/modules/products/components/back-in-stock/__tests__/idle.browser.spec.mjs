import assert from "node:assert/strict"

// Browser check (same conventions as product-tile/__tests__/layout.browser.spec.mjs): run against a Chrome with remote
// debugging and a running storefront. It puts the idle twin next to the real compact request inside the same sold-out card,
// at several card widths, and requires the same height, so the swap cannot shift the page.
const browserPort = Number(process.env.LANE_CHROME_PORT)
const storefrontPort = Number(process.env.LANE_STOREFRONT_PORT)
assert(browserPort >= 12000 && browserPort <= 12999, "A lane Chrome port is required")
assert(storefrontPort >= 12000 && storefrontPort <= 12999, "A lane storefront port is required")
const tabs = await (await fetch(`http://127.0.0.1:${browserPort}/json/list`)).json()
const ws = new WebSocket(tabs.find((tab) => tab.type === "page").webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }))
let sequence = 0
const pending = new Map()
ws.addEventListener("message", (event) => {
  const data = JSON.parse(event.data)
  if (!data.id) return
  const promise = pending.get(data.id)
  pending.delete(data.id)
  if (data.error) promise.reject(new Error(JSON.stringify(data.error)))
  else promise.resolve(data.result)
})
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
  assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails))
  return result.result.value
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  await send("Page.enable")
  await send("Network.enable")
  await send("Network.setCookie", { name: "rf_age_ok", value: "1", domain: "127.0.0.1", path: "/" })
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send("Page.navigate", { url: `http://127.0.0.1:${storefrontPort}/us/store` })
  await sleep(6000)
  await evaluate(`(async () => { for (let i = 0; i < 12; i++) { const b = [...document.querySelectorAll('button')].find(x => /Show more|Load more/i.test(x.textContent)); if (!b) break; b.click(); await new Promise(r => setTimeout(r, 600)) } })()`)
  assert(await evaluate("!!document.querySelector('[data-testid=back-in-stock-button]')"), "A sold-out card with the request is required")
  for (const width of [136, 163.5, 173, 180, 192, 194, 216]) {
    const heights = JSON.parse(await evaluate(`(() => {
      const real = document.querySelector('[data-testid=back-in-stock-button]')
      const wrap = real.parentElement
      wrap.style.width = '${width}px'
      const twinWrap = wrap.cloneNode(false)
      const twin = document.createElement('div')
      twin.setAttribute('aria-hidden', 'true')
      twin.className = real.className.replace(' hover:bg-panel-raised', '')
      twin.textContent = real.textContent
      twinWrap.appendChild(twin)
      twinWrap.style.width = '${width}px'
      wrap.after(twinWrap)
      const out = { real: wrap.getBoundingClientRect().height, twin: twinWrap.getBoundingClientRect().height }
      twinWrap.remove()
      wrap.style.width = ''
      return JSON.stringify(out)
    })()`))
    assert(Math.abs(heights.real - heights.twin) < 0.5, `Idle twin ${heights.twin} px against real button ${heights.real} px at card width ${width}`)
    console.log(`PASS idle twin and button are both ${heights.real.toFixed(2)} px at card width ${width}`)
  }
} finally {
  ws.close()
}
