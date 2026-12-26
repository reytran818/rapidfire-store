/** @jest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import SheetOverlay from "../sheet"

jest.mock("@headlessui/react", () => {
  const React = jest.requireActual<typeof import("react")>("react")
  const Dialog = Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
    Panel: React.forwardRef(function Panel(props: object, ref: unknown) {
      return <div {...props} ref={ref as never} />
    }),
  })
  return { Dialog, Portal: () => null }
})
jest.mock("../header", () => ({ OverlayHeader: () => null }))
jest.mock("@lib/motion/tokens", () => ({
  dur: (name: "fast" | "base" | "slow") => ({ fast: 150, base: 200, slow: 280 })[name],
  ease: () => "linear",
  prefersReducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
}))

const originalDemo = process.env.NEXT_PUBLIC_DEMO_MODE
const animations: { duration: number }[] = []
let reduced: boolean
const changes = new Set<() => void>()
const cancel = jest.fn()
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  animations.length = 0
  reduced = false
  changes.clear()
  cancel.mockClear()
  window.matchMedia = jest.fn(() => ({
    get matches() { return reduced },
    addEventListener: (_event: string, listener: () => void) => changes.add(listener),
    removeEventListener: (_event: string, listener: () => void) => changes.delete(listener),
  }) as unknown as MediaQueryList)
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 400 })
  HTMLElement.prototype.animate = jest.fn((_frames, options) => {
    animations.push(options as { duration: number })
    return { finished: new Promise(() => {}), cancel } as unknown as Animation
  })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.getElementById("main-content")?.remove()
  if (originalDemo === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = originalDemo
})

it.each(["bag", "sm"] as const)("caps %s sheet movement at 200 ms even in the preview", size => {
  process.env.NEXT_PUBLIC_DEMO_MODE = "true"
  act(() => root.render(<SheetOverlay open size={size} onClose={() => {}}>Content</SheetOverlay>))
  expect(animations.length).toBeGreaterThan(0)
  expect(Math.max(...animations.map(a => a.duration))).toBeLessThanOrEqual(200)
})

it("caps live product-sheet movement at level 1", () => {
  delete process.env.NEXT_PUBLIC_DEMO_MODE
  act(() => root.render(<SheetOverlay open size="product" onClose={() => {}}>Content</SheetOverlay>))
  expect(Math.max(...animations.map(a => a.duration))).toBeLessThanOrEqual(200)
})

it("retains the selected 280 ms product entrance in the preview", () => {
  process.env.NEXT_PUBLIC_DEMO_MODE = "true"
  act(() => root.render(<SheetOverlay open size="product" onClose={() => {}}>Content</SheetOverlay>))
  expect(Math.max(...animations.map(a => a.duration))).toBe(280)
})

it("keeps a product sheet launched from an account route at level 1", () => {
  process.env.NEXT_PUBLIC_DEMO_MODE = "true"
  const main = document.createElement("main")
  main.id = "main-content"
  main.innerHTML = '<div data-rf-arcade="1" data-rf-arcade-route="1"></div>'
  document.body.append(main)
  act(() => root.render(<SheetOverlay open size="product" onClose={() => {}}>Content</SheetOverlay>))
  expect(Math.max(...animations.map(a => a.duration))).toBeLessThanOrEqual(200)
})

it("settles an in-flight sheet immediately when reduced motion is selected", () => {
  act(() => root.render(<SheetOverlay open size="bag" onClose={() => {}}>Content</SheetOverlay>))
  expect(animations.length).toBeGreaterThan(0)
  act(() => {
    reduced = true
    changes.forEach(listener => listener())
  })
  expect(cancel).toHaveBeenCalled()
  expect((host.querySelector("[data-sheet]") as HTMLElement).style.transform).toBe("translate3d(0, 0px, 0)")
})

it("opens without motion when reduced motion was already selected", () => {
  reduced = true
  act(() => root.render(<SheetOverlay open size="bag" onClose={() => {}}>Content</SheetOverlay>))
  expect(animations).toEqual([])
  expect((host.querySelector("[data-sheet]") as HTMLElement).style.transform).toBe("translate3d(0, 0px, 0)")
})
