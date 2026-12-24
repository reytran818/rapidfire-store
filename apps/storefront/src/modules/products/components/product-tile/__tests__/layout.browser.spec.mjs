import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

// Run against the lane's existing Chrome and storefront, with a discounted multi-size tile in the bag.
const browserPort = Number(process.env.LANE_CHROME_PORT)
const storefrontPort = Number(process.env.LANE_STOREFRONT_PORT)
assert(browserPort >= 12000 && browserPort <= 12999, "A lane Chrome port is required")
assert(storefrontPort >= 12000 && storefrontPort <= 12999, "A lane storefront port is required")
assert(process.env.LANE_OUT, "A lane output directory is required")
const require = createRequire(import.meta.url)
const axe = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
const shots = path.join(process.env.LANE_OUT, "shots")
fs.mkdirSync(shots, { recursive: true })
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
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence
  pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
  assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails))
  return result.result.value
}
try {
  await send("Page.enable")
  await send("Page.navigate", { url: `http://127.0.0.1:${storefrontPort}/us` })
  for (let tries = 0; tries < 30; tries++) {
    if (await evaluate("[...document.querySelectorAll('[data-testid=product-wrapper]')].some(t => t.querySelector('del') && t.querySelector('[data-testid=tile-bag-badge]'))")) break
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  // Retain the actual component structure and fonts; substitute synthetic prices only for the layout fixture.
  const fixture = await evaluate(`(() => {
    const source = [...document.querySelectorAll('[data-testid=product-wrapper]')].find(t => t.querySelector('del') && t.querySelector('[data-testid=tile-bag-badge]'))
    if (!source) throw new Error('A discounted multi-size tile in the bag is required')
    const main = document.createElement('main')
    main.style.cssText = 'padding:16px'
    main.innerHTML = '<h1 class="font-display text-body font-bold">Layout fixtures</h1><p class="text-body">Synthetic prices for layout checks only.</p>'
    const grid = document.createElement('div')
    grid.style.cssText = 'display:flex;flex-wrap:wrap;gap:16px;margin-top:16px'
    for (const quantity of [0, 1, 12, 999]) {
      const tile = source.cloneNode(true)
      tile.querySelectorAll('img').forEach(image => image.remove())
      tile.style.width = source.getBoundingClientRect().width + 'px'
      tile.style.flex = 'none'
      tile.querySelector('[data-testid=product-title]').textContent = 'Layout fixture'
      // The price is the two-tone figure of the chosen size (symbol + digits), the regular price a <del> under it.
      const figure = tile.querySelector('[data-testid=tile-price] > span:not(.sr-only)')
      figure.children[0].textContent = '$'
      figure.children[1].textContent = '20.50'
      tile.querySelector('del').textContent = '$25.50'
      const badge = tile.querySelector('[data-testid=tile-bag-badge]')
      if (!quantity) badge.remove()
      else badge.querySelector('span').textContent = quantity + ' in cart'
      grid.appendChild(tile)
    }
    main.appendChild(grid)
    return {
      html:main.outerHTML,
      styles:[...document.querySelectorAll('link[rel=stylesheet],style')].map(node=>node.outerHTML).join(''),
      bodyClass:document.body.className,
      htmlClass:document.documentElement.className
    }
  })()`)
  // A plain document prevents app refreshes from replacing a fixture during measurement.
  await send("Page.navigate", { url: `http://127.0.0.1:${storefrontPort}/offline.html` })
  const { frameTree } = await send("Page.getFrameTree")
  await send("Page.setDocumentContent", {
    frameId: frameTree.frame.id,
    html: `<!doctype html><html lang="en" class="${fixture.htmlClass}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tile layout regression</title>${fixture.styles}</head><body class="${fixture.bodyClass}">${fixture.html}</body></html>`,
  })
  await evaluate("document.fonts.ready")
  await evaluate(axe)
  for (const width of [320, 375]) for (const theme of ["light", "dark"]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 812, deviceScaleFactor: 1, mobile: true })
    await evaluate(`document.documentElement.dataset.theme = '${theme}'`)
    const checks = await evaluate(`(() => {
      // Each card: the size band and the price stay inside the card, the struck regular price sits in the price
      // block (not in the action bar), and the card keeps the width of the live card it was cloned from (never a pinned number).
      const tiles = [...document.querySelectorAll('[data-testid=product-wrapper]')]
      const inside = (c, p) => { const r=c.getBoundingClientRect(), q=p.getBoundingClientRect(); return r.left>=q.left-1 && r.right<=q.right+1 && r.top>=q.top-1 && r.bottom<=q.bottom+1 }
      return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,buttons:tiles.map(t=>({
        overflow:t.scrollWidth>t.clientWidth+1,
        misplaced:!!t.querySelector('[data-testid=tile-price-button] del, [data-testid=tile-price-button] [data-testid=tile-bag-badge]'),
        width:t.getBoundingClientRect().width,
        children:[...t.querySelectorAll('[data-testid=tile-size], [data-testid=tile-price]')].map(c=>inside(c,t)),
        chips:[...t.querySelectorAll('[data-testid=tile-size]')].map(c=>{const r=c.getBoundingClientRect(); return {w:r.width,h:r.height,inside:inside(c,t)}})
      }))}
    })()`)
    assert.equal(checks.width, width)
    assert(checks.scrollWidth <= width, "Page overflow")
    assert.equal(checks.buttons.length, 4)
    for (const button of checks.buttons) {
      assert(button.width > 100, 'Card width is the live card width, not a pinned value')
      assert(button.chips.length >= 2 && button.chips.every((chip) => chip.inside && chip.w >= 43.5 && chip.h >= 43.5), 'Size chips stay inside the card and keep a 44 px target')
      assert(!button.overflow && !button.misplaced && button.children.every(Boolean), "Tile action overflow")
    }
    const violations = await evaluate("axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}).then(r=>r.violations.map(v=>v.id))")
    assert.deepEqual(violations, [], "Tile accessibility violations")
    const screenshot = await send("Page.captureScreenshot", { captureBeyondViewport: false })
    fs.writeFileSync(path.join(shots, `tile-fixture-${width}-${theme}.png`), Buffer.from(screenshot.data, "base64"))
    console.log(`PASS discounted tiles at ${width}px ${theme}, quantities 0/1/12/999`)
  }
} finally {
  await send("Page.navigate", { url: `http://127.0.0.1:${storefrontPort}/us` })
  ws.close()
}
