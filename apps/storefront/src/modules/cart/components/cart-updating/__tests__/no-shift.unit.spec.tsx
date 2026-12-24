/** @jest-environment jsdom */
import React, { act, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { CartUpdatingProvider, CartUpdatingRegion, useCartUpdating } from ".."

// Review qa10-fixes findings 4 and 5: the "Updating cart..." line must not move the summary when it comes and goes
// (its space is always kept), and a region whose content renders nothing must not add an empty flex item and its gap.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let api: ReturnType<typeof useCartUpdating> = { updating: false, begin: () => {}, end: () => {} }
function Probe() {
  const value = useCartUpdating()
  useEffect(() => { api = value })
  return null
}
const Nothing = () => null

function mount(ui: React.ReactNode) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => root.render(<CartUpdatingProvider><Probe />{ui}</CartUpdatingProvider>))
  return { host, unmount: () => act(() => root.unmount()) }
}

it("keeps the label's line in the layout, only hidden, so its removal shifts nothing", () => {
  const ui = mount(<CartUpdatingRegion><p>Summary</p></CartUpdatingRegion>)
  const label = () => ui.host.querySelector('[data-testid="cart-updating-label"]') as HTMLElement
  expect(label()).not.toBeNull()
  expect(label().className).toContain("invisible")
  act(() => api.begin("line_1"))
  expect(label().className).not.toContain("invisible")
  expect(label().textContent).toBe("Updating cart...")
  const node = label()
  act(() => api.end("line_1"))
  // the same element stays, hidden: no node is removed from the flow
  expect(label()).toBe(node)
  expect(label().className).toContain("invisible")
  ui.unmount()
})

it("a label-less region whose content renders nothing is hidden, so it adds no gap", () => {
  const ui = mount(<CartUpdatingRegion label={false}><Nothing /></CartUpdatingRegion>)
  const region = ui.host.querySelector('[data-testid="cart-updating-region"]') as HTMLElement
  expect(region.childNodes.length).toBe(0)
  expect(region.className.split(/\s+/)).toContain("empty:hidden")
  ui.unmount()
})
