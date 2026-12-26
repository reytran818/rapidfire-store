/** @jest-environment jsdom */
import React from "react"
import type { Root } from "react-dom/client"

// On a touch screen the search had the cursor in its field only the first time on a page, and the delivery address never had it:
// the dialog library moves the focus to the dialog itself there. An iPhone opens its keyboard only for a field that has the cursor
// before the tap is over. React, that library and Next's loader decide together when that is, so none of them is replaced here. React
// is not quite the one of the shop, though: Next brings its own copy. e2e/mobile/first-field.spec.ts looks at that one, in browsers.

jest.mock("next/dynamic", () => jest.requireActual("next/dist/shared/lib/app-dynamic"))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }), useRouter: () => ({}) }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ upsellFeatured: [] }) }))
jest.mock("@modules/products/components/product-tile", () => () => null)
jest.mock("@modules/layout/components/search/hit-card", () => () => null)

const FIELDS = [
  {
    name: "the search", button: "nav-search-button", field: "search-input", part: "searchPanel" as const,
    opener: async () => {
      const { default: Search } = await import("@modules/layout/components/search")
      return <Search quickLinks={[]} />
    },
  },
  {
    name: "the delivery address", button: "delivery-pill", field: "delivery-input", part: "deliveryPanel" as const,
    opener: async () => {
      const { default: DeliveryPill } = await import("@modules/layout/components/delivery-pill")
      return <DeliveryPill />
    },
  },
]
const PHONE = { on: "a phone", narrow: true, touch: true }
const COMPUTER = { on: "a computer", narrow: false, touch: false }
const SCREENS = [PHONE, { on: "a tablet", narrow: false, touch: true }, COMPUTER]

let root: Root
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const cursor = () => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.getAttribute("role")

/** Somebody comes to the page: nothing of an overlay was drawn yet, and the dialog library has not shown a dialog. */
async function visit({ opener, part }: (typeof FIELDS)[number], { narrow, touch }: typeof PHONE, fetched = true) {
  jest.resetModules()
  window.matchMedia = ((query: string) => ({
    matches: (query.includes("max-width") && narrow) || (query.includes("coarse") && touch),
    addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof window.matchMedia
  const { createRoot } = await import("react-dom/client")
  const parts = await import("@lib/performance/overlay-loaders")
  if (fetched) await Promise.all([parts.overlayShell.load(), parts[part].load()])
  const app = document.createElement("div")
  document.body.append(app)
  root = createRoot(app)
  root.render(await opener())
  // React draws in one step and listens to the address in the next one.
  await pause(5)
  await pause(5)
}

/** Everything a tap starts and nothing that comes after it: promises go on, but no timer and no other task gets a turn. */
async function tap(id: string) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    find(id).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true }))
  }
  for (let step = 0; step < 100; step++) await Promise.resolve()
}

async function close() {
  await tap("overlay-close")
  for (let step = 0; step < 100 && document.querySelector('[role="dialog"]'); step++) await pause(5)
  await pause(5)
}

beforeEach(() => {
  Object.assign(globalThis, {
    // React keeps its own time here, as in a browser. `act` would draw everything at once.
    IS_REACT_ACT_ENVIRONMENT: false,
    CSSTransition: class {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  })
  Object.assign(HTMLElement.prototype, { animate: () => ({ finished: Promise.resolve(), cancel() {} }), getAnimations: () => [] })
})
afterEach(async () => {
  root.unmount()
  await pause(5)
  document.body.innerHTML = ""
  window.history.replaceState(null, "", "/")
})

describe.each(FIELDS)("$name", (subject) => {
  const { button, field } = subject

  test.each(SCREENS)("has the cursor in its field before the tap is over, every time, on $on", async (screen) => {
    await visit(subject, screen)
    for (const time of ["first", "second", "third"]) {
      await tap(button)
      expect([time, cursor()]).toEqual([time, field])
      await pause(20)
      expect([time, "a moment later", cursor()]).toEqual([time, "a moment later", field])
      await close()
      expect([time, "closed", cursor()]).toEqual([time, "closed", button])
    }
  })

  test("gets the cursor with the field when a tap was faster than the code", async () => {
    await visit(subject, PHONE, false)
    await tap(button)
    for (let step = 0; step < 100 && !find(field); step++) await pause(5)
    await pause(5)
    expect(cursor()).toBe(field)
  })

  // A phone held sideways, 390 px high: the overlay starts at its lower edge, and its field ends 240 px further down.
  test.each([
    { ...PHONE, focused: "dialog" }, { ...COMPUTER, focused: field },
  ])("in the lower half of the screen, where a keyboard would cover it, $on has the cursor in the $focused", async ({ focused, ...screen }) => {
    await visit(subject, screen)
    window.innerHeight = 390
    const place = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: 390, bottom: this === find(field) ? 630 : 780 } as DOMRect
    })
    for (const time of ["first", "second"]) {
      await tap(button)
      await pause(20)
      expect([time, cursor()]).toEqual([time, focused])
      await close()
    }
    place.mockRestore()
  })

  // A sheet is still below the screen when the tap ends. Without `preventScroll` Safari scrolls down to it.
  test("does not make the page scroll", async () => {
    await visit(subject, PHONE)
    const focus = jest.spyOn(HTMLElement.prototype, "focus")
    await tap(button)
    await pause(20)
    expect(focus.mock.calls.filter((_call, index) => focus.mock.contexts[index] === find(field))).toEqual([[{ preventScroll: true }]])
    focus.mockRestore()
  })
})
