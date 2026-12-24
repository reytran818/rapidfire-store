/**
 * @jest-environment jsdom
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import HidePhotoOnError from "../hide-photo-on-error"

// The band's pictures are real <img> elements (owner 2026-12-11, full-bleed band). The guard watches THOSE images:
// it never asks the browser for another copy, and a failure (before or after hydration) only marks the frame, which
// turns invisible but keeps its box, so the band never shifts (review round 1, finding 5 of category-hero-images).

let created = 0
beforeEach(() => {
  created = 0
  document.body.innerHTML = ""
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const Native = window.Image
  ;(globalThis as unknown as { Image: unknown }).Image = class extends Native {
    constructor() {
      super()
      created += 1
    }
  }
})

type State = { complete?: boolean; naturalWidth?: number }
// pictures[0] is the sharp picture (`.rf-cat-hero-photo`), pictures[1] the lazy fill (`.rf-cat-hero-fill`).
function mount({ complete = false, naturalWidth = 0, fill }: State & { fill?: State } = {}) {
  const frame = document.createElement("div")
  frame.setAttribute("data-hero-frame", "")
  const pictures = ["rf-cat-hero-photo", "rf-cat-hero-fill"].map((className, i) => {
    const img = document.createElement("img")
    img.className = className
    const state = i === 1 && fill ? fill : { complete, naturalWidth }
    Object.defineProperty(img, "complete", { value: state.complete ?? false })
    Object.defineProperty(img, "naturalWidth", { value: state.naturalWidth ?? 0 })
    frame.appendChild(img)
    return img
  })
  const host = document.createElement("span")
  frame.appendChild(host)
  document.body.appendChild(frame)
  const root = createRoot(host)
  act(() => root.render(<HidePhotoOnError />))
  return { frame, pictures, root }
}

it("leaves a picture that is still loading alone and requests nothing of its own", () => {
  const { frame, root } = mount()
  expect(frame.hasAttribute("data-photo-failed")).toBe(false)
  expect(created).toBe(0)
  act(() => root.unmount())
})

it("leaves a picture that already loaded alone", () => {
  const { frame, root } = mount({ complete: true, naturalWidth: 1000 })
  expect(frame.hasAttribute("data-photo-failed")).toBe(false)
  act(() => root.unmount())
})

it("marks the frame when a picture already failed before hydration", () => {
  const { frame, root } = mount({ complete: true, naturalWidth: 0 })
  expect(frame.hasAttribute("data-photo-failed")).toBe(true)
  act(() => root.unmount())
})

it("marks the frame when the sharp picture fails later, and stops listening on unmount", () => {
  const { frame, pictures, root } = mount()
  act(() => pictures[0].dispatchEvent(new Event("error")))
  expect(frame.hasAttribute("data-photo-failed")).toBe(true)
  frame.removeAttribute("data-photo-failed")
  act(() => root.unmount())
  pictures[0].dispatchEvent(new Event("error"))
  pictures[1].dispatchEvent(new Event("error"))
  expect(frame.hasAttribute("data-photo-failed")).toBe(false)
  expect(pictures[1].style.visibility).toBe("")
})

// Review round 4, finding 4: the fill's own lazy load can fail (for example a second fetch after the memory cache was
// evicted) while the sharp picture loaded. That error hides only the fill, never the loaded sharp picture.
it("hides only the fill when the fill fails later while the sharp picture loaded", () => {
  const { frame, pictures, root } = mount({ complete: true, naturalWidth: 1000 })
  act(() => pictures[1].dispatchEvent(new Event("error")))
  expect(frame.hasAttribute("data-photo-failed")).toBe(false)
  expect(pictures[1].style.visibility).toBe("hidden")
  expect(pictures[0].style.visibility).toBe("")
  act(() => root.unmount())
})

// Review round 3, finding 3: with `--cat-hero-fill: none` (or below 768px) the lazy fill is display:none and never
// loads; a browser may report it `complete` with no natural width. That must never hide the sharp picture that loaded.
it("ignores a lazy fill that reports complete with no width while the sharp picture loaded", () => {
  const { frame, root } = mount({ complete: true, naturalWidth: 1000, fill: { complete: true, naturalWidth: 0 } })
  expect(frame.hasAttribute("data-photo-failed")).toBe(false)
  act(() => root.unmount())
})

it("still marks the frame when the sharp picture failed before hydration, whatever the fill reports", () => {
  const { frame, root } = mount({ complete: true, naturalWidth: 0, fill: { complete: false, naturalWidth: 0 } })
  expect(frame.hasAttribute("data-photo-failed")).toBe(true)
  act(() => root.unmount())
})
