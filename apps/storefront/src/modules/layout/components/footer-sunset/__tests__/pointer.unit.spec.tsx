/** @jest-environment jsdom */
import { SUNSET_POINTER_INIT, SUNSET_POINTER_MARKUP } from "../pointer"

let media: Record<string, boolean>
let observers: ((entries: { isIntersecting: boolean }[]) => void)[]
let frames: FrameRequestCallback[]
const listening = () => (window.addEventListener as jest.Mock).mock.calls.filter(([type]) => type === "pointermove").length
const stopped = () => (window.removeEventListener as jest.Mock).mock.calls.filter(([type]) => type === "pointermove").length
const observe = (entries: { isIntersecting: boolean }[]) => observers[observers.length - 1]?.(entries)

/** Runs the printed initializer the way the page does, with the wrapper as its argument. */
const init = (host: HTMLElement | null) => (0, eval)(`(${SUNSET_POINTER_INIT})`)(host)
function mount() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  init(host)
  return host
}

beforeEach(() => {
  media = { "(hover: hover) and (pointer: fine)": true, "(prefers-reduced-motion: reduce)": false }
  observers = []
  frames = []
  window.matchMedia = ((query: string) => ({ matches: Boolean(media[query]) })) as typeof window.matchMedia
  window.IntersectionObserver = class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      observers.push(callback)
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
  window.requestAnimationFrame = ((callback: FrameRequestCallback) => frames.push(callback)) as typeof requestAnimationFrame
  jest.spyOn(window, "addEventListener")
  jest.spyOn(window, "removeEventListener")
  Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: 500, configurable: true })
})
afterEach(() => jest.restoreAllMocks())

const moveTo = (clientX: number, clientY: number) => {
  const event = new Event("pointermove") as Event & { clientX: number; clientY: number }
  event.clientX = clientX
  event.clientY = clientY
  window.dispatchEvent(event)
}

it("never listens for the pointer on a touch device, and still marks the art live only while it is near", () => {
  media["(hover: hover) and (pointer: fine)"] = false
  const host = mount()
  expect(host.hasAttribute("data-live")).toBe(false)
  observe([{ isIntersecting: true }])
  expect(host.hasAttribute("data-live")).toBe(true)
  expect(listening()).toBe(0)
  observe([{ isIntersecting: false }])
  expect(host.hasAttribute("data-live")).toBe(false)
  expect(listening()).toBe(0)
  expect(stopped()).toBe(0)
})

it("never listens or observes when the shopper asked for reduced motion", () => {
  media["(prefers-reduced-motion: reduce)"] = true
  const host = mount()
  expect(observers).toHaveLength(0)
  expect(listening()).toBe(0)
  expect(host.hasAttribute("data-live")).toBe(false)
})

it("listens only while the footer is near the viewport, passively, and writes once per frame", () => {
  const host = mount()
  expect(listening()).toBe(0)
  observe([{ isIntersecting: true }])
  expect(listening()).toBe(1)
  expect(host.hasAttribute("data-live")).toBe(true)
  expect((window.addEventListener as jest.Mock).mock.calls.find(([type]) => type === "pointermove")[2]).toEqual({ passive: true })

  moveTo(0, 0)
  moveTo(1000, 500)
  moveTo(750, 250)
  expect(frames).toHaveLength(1)
  expect(host.style.getPropertyValue("--sunset-x")).toBe("")
  frames[0](0)
  expect(host.style.getPropertyValue("--sunset-x")).toBe("0.500")
  expect(host.style.getPropertyValue("--sunset-y")).toBe("0.000")
  moveTo(0, 500)
  expect(frames).toHaveLength(2)
  frames[1](0)
  expect(host.style.getPropertyValue("--sunset-x")).toBe("-1.000")
  expect(host.style.getPropertyValue("--sunset-y")).toBe("1.000")

  observe([{ isIntersecting: false }])
  expect(stopped()).toBe(1)
  expect(host.hasAttribute("data-live")).toBe(false)
  moveTo(500, 250)
  expect(frames).toHaveLength(2)
})

it("believes the newest report when several arrive together, so a footer that left the page stops listening", () => {
  const host = mount()
  observe([{ isIntersecting: true }, { isIntersecting: false }])
  expect(host.hasAttribute("data-live")).toBe(false)
  moveTo(500, 250)
  expect(frames).toHaveLength(0)
})

it("is idempotent: a second run on the same wrapper adds no observer and no listener, and no wrapper is no error", () => {
  const host = mount()
  init(host)
  expect(observers).toHaveLength(1)
  observe([{ isIntersecting: true }])
  expect(listening()).toBe(1)
  expect(() => init(null)).not.toThrow()
  expect(observers).toHaveLength(1)
})

it("runs from the printed markup with the art wrapper as its target, also when the markup is inserted in the browser", () => {
  const wrapper = document.createElement("div")
  document.body.appendChild(wrapper)
  const span = document.createElement("span")
  span.hidden = true
  wrapper.appendChild(span)
  // The way React mounts it on a client-side navigation.
  span.innerHTML = SUNSET_POINTER_MARKUP
  const carrier = span.firstElementChild as HTMLElement
  expect(carrier.tagName).toBe("STYLE")
  expect(carrier.textContent).toBe("")
  carrier.dispatchEvent(new Event("load"))
  expect(observers).toHaveLength(1)
  observe([{ isIntersecting: true }])
  expect(wrapper.hasAttribute("data-live")).toBe(true)
  expect(span.hasAttribute("data-live")).toBe(false)
  carrier.dispatchEvent(new Event("load"))
  expect(observers).toHaveLength(1)
})

it("ships no client component: the footer art has no module the browser must download", () => {
  const fs = jest.requireActual("node:fs") as typeof import("node:fs")
  const path = jest.requireActual("node:path") as typeof import("node:path")
  const dir = path.resolve(__dirname, "..")
  expect(fs.readdirSync(dir).filter((f) => !f.startsWith("__")).sort()).toEqual(["index.tsx", "pointer.ts"])
  for (const file of ["index.tsx", "pointer.ts"]) {
    const source = fs.readFileSync(path.join(dir, file), "utf8")
    expect(source).not.toMatch(/["']use client["']|useEffect|useRef|useState/)
  }
})
