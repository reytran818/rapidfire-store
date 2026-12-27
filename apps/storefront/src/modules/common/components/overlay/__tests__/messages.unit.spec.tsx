/** @jest-environment jsdom */
import React, { act, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { ToastProvider, useToast } from "@lib/context/toast-context"
import DeferredToastRegion from "@modules/common/components/toast-region/deferred"
import OverlayBar from "../bar"
import Overlay from "../content"

// "Removed ... Undo" lay behind the open sheet. The dialog library (the real one here) takes the page behind a dialog out of use
// and closes the dialog on a tap outside it: "Undo" could be read, but the tap went to Add to cart or closed the cart.
// e2e/mobile/notices.spec.ts checks the same with a finger in a real browser.

jest.mock("next/dynamic", () => (load: () => Promise<{ default: React.ComponentType }>) => {
  const Part = jest.requireActual<typeof React>("react").lazy(load)
  return function Later() { return <Suspense fallback={null}><Part /></Suspense> }
})

let phone: boolean
let show: ReturnType<typeof useToast>["show"]
let root: ReturnType<typeof createRoot>
/** An overlay leaves at once. A test that looks at one on its way out sets how long that takes. */
let leaving: Promise<void> | undefined
/** Who watches the size of what. (The dialog library does so too.) */
const observers = new Set<{ nodes: Element[]; callback: () => void }>()

class Transition { finished = leaving }

beforeEach(() => {
  phone = true
  leaving = undefined
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width") && phone, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof window.matchMedia
  // The sheet moves by `animate`, the other overlays by CSS transitions.
  Object.assign(HTMLElement.prototype, {
    animate: () => ({ finished: leaving ?? Promise.resolve(), cancel() {} }),
    getAnimations: () => (leaving ? [new Transition()] : []),
  })
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    CSSTransition: Transition,
    ResizeObserver: class {
      nodes: Element[] = []
      constructor(public callback: () => void) { observers.add(this) }
      observe(node: Element) { this.nodes.push(node) }
      unobserve() {}
      disconnect() { observers.delete(this) }
    },
  })
  const app = document.createElement("div")
  document.body.append(app)
  root = createRoot(app)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ""
})

function Page({ children }: { children?: React.ReactNode }) {
  show = useToast().show
  return <><DeferredToastRegion />{children}</>
}
const draw = (...overlays: React.ReactNode[]) => act(async () => root.render(<ToastProvider><Page>{overlays}</Page></ToastProvider>))
const say = (onClick = () => {}) => act(async () => { show({ message: "Removed Znackz", action: { label: "Undo", onClick } }) })
/** The dialog around the only message, "page" when it is in none. */
const where = () => {
  const messages = document.querySelectorAll('[data-testid="toast"]')
  expect(messages).toHaveLength(1)
  return messages[0].closest('[role="dialog"]')?.getAttribute("aria-label") ?? "page"
}
/**
 * Even an overlay that leaves at once needs a few frames. Each in an `act` of its own: React draws when one ends. One that never
 * leaves is not waited for without end: then only the tests that need it gone fail, and they say where the message is.
 */
const gone = async () => {
  for (let step = 0; step < 100 && document.querySelector('[role="dialog"]'); step++) {
    await act(async () => { await new Promise((next) => setTimeout(next, 5)) })
  }
}
const tap = (target: Element) => act(async () => {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true }))
  }
})

describe.each([
  ["a sheet on a phone", "modal", true],
  ["a window on a computer", "modal", false],
  ["the menu", "drawer", true],
  ["the search", "top", true],
] as const)("a message while %s is open", (_name, variant, onPhone) => {
  const overlay = (open: boolean, onClose = () => {}) => (
    <Overlay key="cart" open={open} onClose={onClose} variant={variant} label="Cart" bare><button type="button">Checkout</button></Overlay>
  )
  beforeEach(() => { phone = onPhone })

  test("is part of it: Undo works and leaves it open", async () => {
    const undo = jest.fn()
    const close = jest.fn()
    await draw(overlay(true, close))
    await say(undo)
    expect(where()).toBe("Cart")
    await tap(document.querySelector('[data-testid="toast-action"]')!)
    expect(undo).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
  })

  test("goes back to the page when it has closed", async () => {
    await draw(overlay(false))
    await say()
    expect(where()).toBe("page")
    await draw(overlay(true))
    expect(where()).toBe("Cart")
    await draw(overlay(false))
    await gone()
    expect(where()).toBe("page")
  })

  // The page behind stays out of use until the overlay is gone: "Undo" was dead for that moment.
  test("can still be used while it closes", async () => {
    const undo = jest.fn()
    await draw(overlay(true))
    await say(undo)
    let left = () => {}
    leaving = new Promise((resolve) => { left = resolve })
    await draw(overlay(false))
    expect(where()).toBe("Cart")
    await tap(document.querySelector('[data-testid="toast-action"]')!)
    expect(undo).toHaveBeenCalledTimes(1)
    leaving = undefined
    left()
    await gone()
    expect(where()).toBe("page")
  })
})

test("a message is in the dialog that was opened last", async () => {
  const overlay = (label: string) => <Overlay key={label} open onClose={() => {}} label={label} bare><button type="button">Close</button></Overlay>
  await draw(overlay("Product"))
  await say()
  await draw(overlay("Product"), overlay("Cart"))
  expect(where()).toBe("Cart")
  await draw(overlay("Product"))
  expect(where()).toBe("Product")
})

describe("the bar at the bottom of an overlay", () => {
  // jsdom draws nothing: the places come from data attributes.
  const place = (name: "offsetTop" | "offsetHeight" | "clientHeight", read: (node: HTMLElement) => number) =>
    jest.spyOn(HTMLElement.prototype, name as "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return read(this) })
  const cart = (children: React.ReactNode) => <Overlay key="cart" open onClose={() => {}} label="Cart" bare>{children}</Overlay>
  const said = (node = document.querySelector<HTMLElement>('[role="dialog"]')!) => node.style.getPropertyValue("--rf-overlay-bar-measured")
  const watcher = () => Array.from(observers).find(({ nodes }) => nodes.some((node) => node.id === "bar"))
  let barHeight: number
  let panelTop: number

  beforeEach(() => {
    barHeight = 85
    panelTop = 44
    place("clientHeight", () => 844)
    place("offsetHeight", (node) => (node.id === "bar" ? barHeight : 800))
    place("offsetTop", (node) => (node.id === "bar" ? 700 : node.id === "wrap" ? 15 : node.matches("[data-rf-overlay]") ? panelTop : 0))
    jest.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
      return this.id === "bar" ? this.closest("#wrap") ?? this.closest("[data-rf-overlay]") : this.id === "wrap" ? this.closest("[data-rf-overlay]") : this.parentElement
    })
  })
  afterEach(() => jest.restoreAllMocks())

  test("tells the dialog how far it reaches from the bottom edge, and nothing once it is gone", async () => {
    await draw(cart(<OverlayBar id="bar" />))
    expect(said()).toBe("100px")
    expect(said(document.documentElement)).toBe("")
    await draw(cart(<p>Nothing in your cart yet. Start with a brand you know.</p>))
    expect(said()).toBe("")
    expect(watcher()).toBeUndefined()
  })

  test("measures again when the bar, the sheet or the screen gets another size", async () => {
    await draw(cart(<OverlayBar id="bar" />))
    const panel = document.querySelector("[data-rf-overlay]")!
    expect(watcher()?.nodes.map((node) => (node === panel ? "sheet" : node === panel.parentElement ? "screen" : node.id)))
      .toEqual(["bar", "sheet", "screen"])
    panelTop = 24
    watcher()!.callback()
    expect(said()).toBe("120px")
  })

  test("counts from the overlay's edge, whatever is around the bar", async () => {
    await draw(cart(<div id="wrap"><OverlayBar id="bar" /></div>))
    expect(said()).toBe("85px")
  })

  test("takes nothing where it is not shown (the product window on a computer)", async () => {
    barHeight = 0
    await draw(cart(<OverlayBar id="bar" />))
    expect(said()).toBe("0px")
  })
})
