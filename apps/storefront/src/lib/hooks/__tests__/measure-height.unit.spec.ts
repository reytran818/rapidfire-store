/**
 * @jest-environment jsdom
 */
// A measured height is published under its own custom property. It never writes --rf-tabbar-h
// (the rem token the bars use as their minimum), so a bar cannot feed its own size back into itself.
import { observeHeight } from "../measure-height"

type Observer = { callback: () => void; observed: unknown[]; disconnected: boolean }

describe("observeHeight", () => {
  let observers: Observer[]

  beforeEach(() => {
    observers = []
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      record: Observer
      constructor(callback: () => void) {
        this.record = { callback, observed: [], disconnected: false }
        observers.push(this.record)
      }
      observe(target: unknown) {
        this.record.observed.push(target)
      }
      disconnect() {
        this.record.disconnected = true
      }
    }
    document.documentElement.removeAttribute("style")
  })

  afterEach(() => {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  })

  function node(height: number) {
    const el = document.createElement("div")
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => height })
    return el
  }

  test("publishes the measured height under the given property", () => {
    observeHeight(node(72), "--rf-tabbar-measured")
    expect(document.documentElement.style.getPropertyValue("--rf-tabbar-measured")).toBe("72px")
  })

  test("never writes the rem token the bars use as their minimum", () => {
    observeHeight(node(72), "--rf-tabbar-measured")
    expect(document.documentElement.style.getPropertyValue("--rf-tabbar-h")).toBe("")
  })

  test("re-publishes when the element resizes", () => {
    let height = 56
    const el = node(0)
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => height })
    observeHeight(el, "--rf-header-measured")
    height = 91
    observers[0].callback()
    expect(document.documentElement.style.getPropertyValue("--rf-header-measured")).toBe("91px")
  })

  test("cleanup disconnects the observer and removes the property", () => {
    const cleanup = observeHeight(node(72), "--rf-tabbar-measured")
    cleanup()
    expect(observers[0].disconnected).toBe(true)
    expect(document.documentElement.style.getPropertyValue("--rf-tabbar-measured")).toBe("")
  })

  test("does nothing without ResizeObserver, so the rem fallback applies", () => {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
    const cleanup = observeHeight(node(72), "--rf-tabbar-measured")
    expect(document.documentElement.style.getPropertyValue("--rf-tabbar-measured")).toBe("")
    expect(typeof cleanup).toBe("function")
    cleanup()
  })
})
