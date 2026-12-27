/** @jest-environment jsdom */
import { mountHeroSlider } from "../hero-slider-controller"

let clean: () => void
let reduced = false
let resize: ResizeObserverCallback
beforeEach(() => {
  reduced = false
  document.documentElement.style.fontSize = "16px"
  Object.defineProperty(window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: query.includes("max-width") || reduced }) })
  global.ResizeObserver = jest.fn((callback) => {
    resize = callback
    return { observe: jest.fn(), disconnect: jest.fn() }
  }) as unknown as typeof ResizeObserver
  document.body.innerHTML = `<main data-rf-arcade="2"><section data-home-hero>
    <div data-hero-track>${[0, 1, 2].map((i) => `<div data-hero-slide aria-label="${i + 1} of 3" ${i ? "inert" : ""}>
      <div class="rf-home-banner-frame"><div class="rf-home-banner-art"><picture><source data-srcset="/${i}.avif"><img data-src="/${i}.webp" width="828" height="1240"></picture></div><div class="rf-home-banner-copy"><a href="/store">See the menu</a></div></div>
    </div>`).join("")}</div>
    <button data-hero-step="-1">Previous</button><button data-hero-step="1">Next</button>
    ${[0, 1, 2].map((i) => `<button data-hero-dot="${i}" aria-current="${i === 0}">${i}</button>`).join("")}
    <span data-hero-status aria-live="polite"></span>
  </section></main>`
  Object.defineProperty(track(), "clientWidth", { value: 375 })
  Object.defineProperty(track(), "scrollTo", { value: jest.fn(({ left }: ScrollToOptions) => { track().scrollLeft = left ?? 0 }) })
  HTMLImageElement.prototype.decode = jest.fn().mockResolvedValue(undefined)
})
afterEach(() => { clean?.(); document.body.innerHTML = "" })
const root = () => document.querySelector<HTMLElement>("[data-home-hero]")!
const track = () => document.querySelector<HTMLElement>("[data-hero-track]")!
const dot = (i: number) => document.querySelector<HTMLButtonElement>(`[data-hero-dot="${i}"]`)!
const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

it("does not advance or request later images on mount", () => {
  clean = mountHeroSlider(root())
  expect(track().scrollTo).not.toHaveBeenCalled()
  expect(document.querySelector("img[src]")).toBeNull()
  expect(dot(0).getAttribute("aria-current")).toBe("true")
})

it("loads the requested picture, updates the current dot, announcement and inert slides", async () => {
  clean = mountHeroSlider(root())
  dot(2).click()
  await settle()
  expect(document.querySelectorAll("img[src]")).toHaveLength(1)
  expect(document.querySelectorAll("source[srcset]")).toHaveLength(1)
  expect(dot(2).getAttribute("aria-current")).toBe("true")
  expect(root().querySelector("[data-hero-status]")?.textContent).toBe("3 of 3")
  expect(root().querySelectorAll("[data-hero-slide]")[0].hasAttribute("inert")).toBe(true)
  expect(root().querySelectorAll("[data-hero-slide]")[2].hasAttribute("inert")).toBe(false)
})

it("keeps the newest intent when a previous image decodes late", async () => {
  let resolve!: () => void
  HTMLImageElement.prototype.decode = jest.fn().mockImplementationOnce(() => new Promise<void>((r) => { resolve = r })).mockResolvedValue(undefined)
  clean = mountHeroSlider(root())
  dot(1).click()
  dot(2).click()
  await settle()
  resolve()
  await settle()
  expect(dot(2).getAttribute("aria-current")).toBe("true")
})

it("moves focus only when a focused outgoing slide becomes inert", async () => {
  clean = mountHeroSlider(root())
  const oldLink = root().querySelector<HTMLAnchorElement>("a")!
  oldLink.focus()
  oldLink.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
  await settle()
  expect(document.activeElement).toBe(root().querySelectorAll("[data-hero-slide] a")[1])
  dot(2).focus()
  dot(2).click()
  await settle()
  expect(document.activeElement).toBe(dot(2))
})

it.each(["1", "2"])("uses instant jumps with reduced motion at level %s", async (level) => {
  reduced = true
  document.querySelector("main")!.dataset.rfArcade = level
  clean = mountHeroSlider(root())
  dot(1).click()
  await settle()
  expect(track().scrollTo).toHaveBeenCalledWith({ left: 375, behavior: "instant" })
  expect(root().hasAttribute("data-cut")).toBe(false)
})

it("keeps level 1 free of the bolt cut and clamps navigation at both ends", async () => {
  document.querySelector("main")!.dataset.rfArcade = "1"
  clean = mountHeroSlider(root())
  root().querySelector<HTMLButtonElement>('[data-hero-step="-1"]')!.click()
  expect(track().scrollTo).not.toHaveBeenCalled()
  dot(2).click()
  await settle()
  expect(root().hasAttribute("data-cut")).toBe(false)
  const next = root().querySelector<HTMLButtonElement>('[data-hero-step="1"]')!
  expect(next.disabled).toBe(false)
  expect(next.getAttribute("aria-disabled")).toBe("true")
})

it("cleans up event handlers and ignores a pending decode after unmount", async () => {
  let resolve!: () => void
  HTMLImageElement.prototype.decode = jest.fn(() => new Promise<void>((r) => { resolve = r }))
  clean = mountHeroSlider(root())
  dot(1).click()
  clean()
  resolve()
  await settle()
  expect(track().scrollTo).not.toHaveBeenCalled()
})

it.each(["16px", "32px"])("gives copy and controls a black reading area outside the approved fade at %s", (size) => {
  document.documentElement.style.fontSize = size
  const slide = root().querySelector<HTMLElement>("[data-hero-slide]")!
  slide.dataset.copyZones = '{"1530":0.61}'
  const img = slide.querySelector("img")!
  Object.defineProperty(img, "naturalHeight", { value: 1530 })
  img.getBoundingClientRect = () => ({ height: 600 } as DOMRect)
  const copy = slide.querySelector<HTMLElement>(".rf-home-banner-copy")!
  copy.getBoundingClientRect = () => ({ height: 500 } as DOMRect)
  clean = mountHeroSlider(root())
  expect(slide.hasAttribute("data-copy-expanded")).toBe(true)
  expect(slide.style.getPropertyValue("--hero-copy-start")).toBe("366px")
  copy.getBoundingClientRect = () => ({ height: 220 } as DOMRect)
  resize([], {} as ResizeObserver)
  expect(slide.hasAttribute("data-copy-expanded")).toBe(false)
})

it("fits the bolt to the incoming photograph, keeping the copy outside the clip", async () => {
  root().getBoundingClientRect = () => ({ left: 50, top: 30 } as DOMRect)
  root().querySelectorAll<HTMLElement>(".rf-home-banner-art")[1].getBoundingClientRect = () =>
    ({ left: 1075, top: 30, width: 740, height: 544 } as DOMRect)
  clean = mountHeroSlider(root())
  dot(1).click()
  await settle()
  expect(root().style.getPropertyValue("--rf-edge-x")).toBe("650px")
  expect(root().style.getPropertyValue("--rf-edge-y")).toBe("0px")
  expect(root().style.getPropertyValue("--rf-edge-w")).toBe("740px")
  expect(root().style.getPropertyValue("--rf-edge-h")).toBe("544px")
})


it("resets retained scroll and accessibility state when the slide configuration remounts", () => {
  track().scrollLeft = 750
  dot(0).setAttribute("aria-current", "false")
  dot(2).setAttribute("aria-current", "true")
  const slides = root().querySelectorAll("[data-hero-slide]")
  slides[0].setAttribute("inert", "")
  slides[2].removeAttribute("inert")
  slides[2].querySelector<HTMLAnchorElement>("a")!.focus()
  clean = mountHeroSlider(root())
  expect(track().scrollLeft).toBe(0)
  expect(dot(0).getAttribute("aria-current")).toBe("true")
  expect(dot(2).getAttribute("aria-current")).toBe("false")
  expect(slides[0].hasAttribute("inert")).toBe(false)
  expect(slides[2].hasAttribute("inert")).toBe(true)
  expect(document.activeElement).toBe(slides[0].querySelector("a"))
})

it("ignores a stale scrollend while a newer plain move is still travelling, then accepts native scrolling after arrival", async () => {
  document.querySelector("main")!.dataset.rfArcade = "1"
  clean = mountHeroSlider(root())
  dot(2).click()
  await settle()
  dot(0).click()
  await settle()
  track().scrollLeft = 750
  track().dispatchEvent(new Event("scrollend"))
  track().scrollLeft = 600
  track().dispatchEvent(new Event("scroll"))
  await settle()
  expect(dot(0).getAttribute("aria-current")).toBe("true")
  track().scrollLeft = 0
  track().dispatchEvent(new Event("scrollend"))
  track().scrollLeft = 375
  track().dispatchEvent(new Event("scroll"))
  await settle()
  expect(dot(1).getAttribute("aria-current")).toBe("true")
})

it("lets a horizontal trackpad gesture take over an unfinished plain move", async () => {
  document.querySelector("main")!.dataset.rfArcade = "1"
  clean = mountHeroSlider(root())
  dot(2).click()
  await settle()
  track().dispatchEvent(new WheelEvent("wheel", { deltaX: -375 }))
  track().scrollLeft = 375
  track().dispatchEvent(new Event("scroll"))
  await settle()
  expect(dot(1).getAttribute("aria-current")).toBe("true")
})

it("anchors the shared controls in the reserved bottom of the active copy block", () => {
  const row = document.createElement("div")
  row.className = "rf-hero-controls"
  root().append(row)
  root().querySelectorAll<HTMLElement>(".rf-home-banner-copy").forEach((copy) => {
    copy.getBoundingClientRect = () => ({ left: 16, bottom: 600, width: 320, height: 200 } as DOMRect)
  })
  clean = mountHeroSlider(root())
  expect(row.style.top).toBe("540px")
  expect(row.style.width).toBe("288px")
})

it("keeps the row in the viewport when selecting an offscreen slide", async () => {
  const row = document.createElement("div")
  row.className = "rf-hero-controls"
  root().append(row)
  root().querySelectorAll<HTMLElement>(".rf-home-banner-copy").forEach((other) => {
    other.getBoundingClientRect = () => ({ left: 0, bottom: 600, width: 375, height: 200 } as DOMRect)
  })
  const copy = root().querySelectorAll<HTMLElement>(".rf-home-banner-copy")[1]
  copy.getBoundingClientRect = () => ({ left: 375 - track().scrollLeft, bottom: 600, width: 375, height: 200 } as DOMRect)
  root().querySelectorAll<HTMLElement>("[data-hero-slide]")[1].getBoundingClientRect = () => ({ left: 375 - track().scrollLeft } as DOMRect)
  clean = mountHeroSlider(root())
  dot(1).click()
  await settle()
  expect(row.style.left).toBe("16px")
  expect(row.style.width).toBe("343px")
})

it("holds one controls baseline below every slide's copy, so a transition never moves the row", async () => {
  const row = document.createElement("div")
  row.className = "rf-hero-controls"
  root().append(row)
  const copies = root().querySelectorAll<HTMLElement>(".rf-home-banner-copy")
  ;[600, 520, 560].forEach((bottom, i) => {
    copies[i].getBoundingClientRect = () => ({ left: 0, bottom, width: 375, height: 200 } as DOMRect)
  })
  const tops: string[] = []
  ;(track().scrollTo as jest.Mock).mockImplementation(({ left }: ScrollToOptions) => {
    tops.push(row.style.top)
    track().scrollLeft = left ?? 0
  })
  clean = mountHeroSlider(root())
  expect(row.style.top).toBe("540px")
  dot(1).click()
  await settle()
  expect(tops).toEqual(["540px"])
  expect(row.style.top).toBe("540px")
})

it("moves keyboard focus to the selected dot when navigation starts in the dot strip", async () => {
  const strip = document.createElement("div")
  strip.className = "rf-hero-dots"
  root().querySelectorAll("[data-hero-dot]").forEach((button) => strip.append(button))
  root().append(strip)
  clean = mountHeroSlider(root())
  dot(0).focus()
  dot(0).dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))
  await settle()
  expect(dot(2).getAttribute("aria-current")).toBe("true")
  expect(document.activeElement).toBe(dot(2))
  const next = root().querySelector<HTMLButtonElement>('[data-hero-step="1"]')!
  root().querySelector<HTMLButtonElement>('[data-hero-step="-1"]')!.focus()
  root().querySelector<HTMLButtonElement>('[data-hero-step="-1"]')!.click()
  await settle()
  expect(document.activeElement).toBe(root().querySelector('[data-hero-step="-1"]'))
  expect(next.disabled).toBe(false)
  expect(next.getAttribute("aria-disabled")).toBe("false")
})

describe("review-home-refresh-4 fixes", () => {
  const step = (d: -1 | 1) => root().querySelector<HTMLButtonElement>(`[data-hero-step="${d}"]`)!
  const press = (el: HTMLElement, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))

  it.each([1, -1] as const)("keeps the boundary arrow (%s) focusable and inert to activation at its end", async (d) => {
    document.querySelector("main")!.dataset.rfArcade = "1"
    clean = mountHeroSlider(root())
    if (d === 1) { dot(1).click(); await settle() }
    const arrow = step(d)
    arrow.focus()
    if (d === 1) { arrow.click(); await settle() }
    // At the end: focus is retained, the arrow is announced as unavailable, never natively disabled.
    expect(document.activeElement).toBe(arrow)
    expect(arrow.disabled).toBe(false)
    expect(arrow.getAttribute("aria-disabled")).toBe("true")
    const calls = (track().scrollTo as jest.Mock).mock.calls.length
    const current = root().querySelector('[data-hero-dot][aria-current="true"]')
    arrow.click()
    press(arrow, "Enter")
    await settle()
    expect((track().scrollTo as jest.Mock).mock.calls.length).toBe(calls)
    expect(root().querySelector('[data-hero-dot][aria-current="true"]')).toBe(current)
    expect(document.activeElement).toBe(arrow)
    expect(step(d === 1 ? -1 : 1).getAttribute("aria-disabled")).toBe("false")
  })

  it("jumps instantly across non-adjacent slides and loads only the destination; adjacent moves stay smooth", async () => {
    document.querySelector("main")!.dataset.rfArcade = "1"
    clean = mountHeroSlider(root())
    dot(2).click()
    await settle()
    expect(track().scrollTo).toHaveBeenLastCalledWith({ left: 750, behavior: "instant" })
    expect(root().querySelectorAll("[data-hero-slide]")[1].querySelector("img")!.hasAttribute("src")).toBe(false)
    dot(1).click()
    await settle()
    expect(track().scrollTo).toHaveBeenLastCalledWith({ left: 375, behavior: "smooth" })
    press(dot(1), "Home")
    await settle()
    expect(track().scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" })
    press(dot(0), "End")
    await settle()
    expect(track().scrollTo).toHaveBeenLastCalledWith({ left: 750, behavior: "instant" })
  })

  it("scrolls a focused control above the phone tab bar and below the header without moving the baseline", async () => {
    const row = document.createElement("div")
    row.className = "rf-hero-controls"
    root().querySelectorAll("[data-hero-dot], [data-hero-step]").forEach((b) => row.append(b))
    root().append(row)
    root().querySelectorAll<HTMLElement>(".rf-home-banner-copy").forEach((copy) => {
      copy.getBoundingClientRect = () => ({ left: 0, bottom: 648, width: 320, height: 200 } as DOMRect)
    })
    const tabs = document.createElement("nav")
    tabs.dataset.testid = "tab-bar"
    tabs.getBoundingClientRect = () => ({ top: 584, bottom: 640, height: 56 } as DOMRect)
    document.body.append(tabs)
    document.documentElement.style.setProperty("--rf-header-measured", "56px")
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 640 })
    const scrollBy = jest.fn()
    Object.defineProperty(window, "scrollBy", { configurable: true, value: scrollBy })
    let offset = 0
    row.querySelectorAll<HTMLElement>("button").forEach((b) => {
      b.getBoundingClientRect = () => ({ top: 588 - offset, bottom: 632 - offset, left: 0, right: 44, height: 44 } as DOMRect)
    })
    clean = mountHeroSlider(root())
    const top = row.style.top
    dot(0).focus()
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 56, behavior: "instant" })
    offset = 56
    press(dot(0), "End")
    await settle()
    expect(document.activeElement).toBe(dot(2))
    // Already clear of the tabs: no further scroll, and the shared baseline never moved.
    expect(scrollBy).toHaveBeenCalledTimes(1)
    expect(row.style.top).toBe(top)
    // Under the header: scroll up to clear it.
    offset = 588 - 20
    step(-1).focus()
    expect(scrollBy).toHaveBeenLastCalledWith({ top: -44, behavior: "instant" })
    tabs.remove()
    document.documentElement.style.removeProperty("--rf-header-measured")
  })
})

describe("desktop (64rem and wider): full-bleed slides", () => {
  const desktop = () => Object.defineProperty(window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: query.includes("min-width") || (query.includes("reduce") && reduced) }) })
  const box = (r: Partial<DOMRect>) => () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, ...r } as DOMRect)

  it("sets the controls row in the pack-free band at the bottom of the tallest frame, at the page gutter", () => {
    desktop()
    const row = document.createElement("div")
    row.className = "rf-hero-controls"
    root().append(row)
    root().getBoundingClientRect = box({ top: 100 })
    track().getBoundingClientRect = box({ left: 0 })
    root().querySelectorAll<HTMLElement>(".rf-home-banner-frame").forEach((frame, i) => {
      frame.getBoundingClientRect = box({ top: 100, bottom: 100 + (i === 1 ? 900 : 776) })
    })
    clean = mountHeroSlider(root())
    // 80 px band, 44 px row: 18 px above the frame bottom.
    expect(row.style.top).toBe(`${900 - 62}px`)
    expect(row.style.left).toBe("24px")
    // The row shrinks to its controls, so its flat ground covers only the arrows and dots.
    expect(row.style.width).toBe("")
  })

  it("stacks a slide whose overlay copy outgrows its pack-free zone, and returns it when it fits again", () => {
    desktop()
    const slides = root().querySelectorAll<HTMLElement>("[data-hero-slide]")
    const copy = slides[1].querySelector<HTMLElement>(".rf-home-banner-copy")!
    const link = copy.querySelector("a")!
    copy.getBoundingClientRect = box({ left: 0, top: 0, right: 300, bottom: 400 })
    let linkBottom = 480
    link.getBoundingClientRect = () => ({ left: 24, top: linkBottom - 48, right: 160, bottom: linkBottom, width: 136, height: 48 } as DOMRect)
    clean = mountHeroSlider(root())
    expect(slides[1].hasAttribute("data-desktop-stack")).toBe(true)
    expect(slides[0].hasAttribute("data-desktop-stack")).toBe(false)
    linkBottom = 360
    resize([], {} as ResizeObserver)
    expect(slides[1].hasAttribute("data-desktop-stack")).toBe(false)
  })

  // review-slider-desktop finding 1: at 1440 x 900 with 200% text the one-word titles no longer fit their zone. Desktop
  // headings do not break inside a word, so the word overflows the heading box; that must stack the slide.
  it.each(["Deals", "Devour"])("stacks the %s slide when its one-word heading overflows at 200%% text", (title) => {
    desktop()
    const slides = root().querySelectorAll<HTMLElement>("[data-hero-slide]")
    const copy = slides[2].querySelector<HTMLElement>(".rf-home-banner-copy")!
    copy.insertAdjacentHTML("afterbegin", `<h2>${title}</h2>`)
    const heading = copy.querySelector("h2")!
    copy.getBoundingClientRect = box({ left: 1000, top: 100, right: 1180, bottom: 600 })
    heading.getBoundingClientRect = box({ left: 1016, top: 116, right: 1164, bottom: 212 })
    copy.querySelector("a")!.getBoundingClientRect = box({ left: 1016, top: 228, right: 1164, bottom: 276 })
    let word = 290
    Object.defineProperty(heading, "clientWidth", { configurable: true, get: () => 148 })
    Object.defineProperty(heading, "scrollWidth", { configurable: true, get: () => word })
    clean = mountHeroSlider(root())
    expect(slides[2].hasAttribute("data-desktop-stack")).toBe(true)
    word = 148
    resize([], {} as ResizeObserver)
    expect(slides[2].hasAttribute("data-desktop-stack")).toBe(false)
  })

  // slider-electric: the action spark overhangs the action's corner (aria-hidden, absolutely placed). Its overhang
  // widens the link's scroll width but not its box; that must never stack the slide.
  it("does not stack a slide because a decoration overhangs the action corner", () => {
    desktop()
    const slides = root().querySelectorAll<HTMLElement>("[data-hero-slide]")
    const copy = slides[1].querySelector<HTMLElement>(".rf-home-banner-copy")!
    const link = copy.querySelector("a")!
    copy.getBoundingClientRect = box({ left: 0, top: 0, right: 300, bottom: 400 })
    link.getBoundingClientRect = box({ left: 24, top: 300, right: 160, bottom: 348 })
    Object.defineProperty(link, "clientWidth", { configurable: true, get: () => 136 })
    Object.defineProperty(link, "scrollWidth", { configurable: true, get: () => 142 })
    clean = mountHeroSlider(root())
    expect(slides[1].hasAttribute("data-desktop-stack")).toBe(false)
  })

  it("never stacks on phones and tablets", () => {
    const slides = root().querySelectorAll<HTMLElement>("[data-hero-slide]")
    const copy = slides[1].querySelector<HTMLElement>(".rf-home-banner-copy")!
    copy.getBoundingClientRect = box({ right: 300, bottom: 400 })
    copy.querySelector("a")!.getBoundingClientRect = box({ right: 160, bottom: 480 })
    clean = mountHeroSlider(root())
    expect(slides[1].hasAttribute("data-desktop-stack")).toBe(false)
  })

  it("loads a deferred brand logo with its slide picture", async () => {
    const copy = root().querySelectorAll<HTMLElement>(".rf-home-banner-copy")[2]
    copy.insertAdjacentHTML("afterbegin", '<h2><img class="rf-hero-logo" data-src="/brand-logos/x.webp" alt="X" loading="lazy"></h2>')
    clean = mountHeroSlider(root())
    expect(document.querySelector(".rf-hero-logo[src]")).toBeNull()
    dot(2).click()
    await settle()
    expect(document.querySelector(".rf-hero-logo")!.getAttribute("src")).toBe("/brand-logos/x.webp")
  })
})

it("charges the electricity on arrival when the level 2 layer is rendered, and stays inert without it", async () => {
  clean = mountHeroSlider(root())
  dot(1).click()
  await settle()
  expect(document.querySelector("[data-volt-run], [data-volt-arrive]")).toBeNull()
  clean()
  root().setAttribute("data-volt", "subtle")
  const dots = document.createElement("div")
  dots.className = "rf-hero-dots"
  ;[0, 1, 2].forEach((i) => dots.appendChild(dot(i)))
  const row = document.createElement("div")
  row.className = "rf-hero-controls"
  row.append(dots)
  row.insertAdjacentHTML("beforeend", `<span data-volt-layer aria-hidden="true"><svg><path></path><path></path><path></path></svg></span>`)
  root().append(row)
  clean = mountHeroSlider(root())
  dot(2).click()
  await settle()
  expect(root().querySelector("[data-volt-layer]")!.hasAttribute("data-volt-run")).toBe(true)
  expect(root().querySelectorAll("[data-hero-slide]")[2].hasAttribute("data-volt-arrive")).toBe(true)
})

it("draws a fresh electric cut edge on every level 2 slide change, a different shape each time", async () => {
  root().setAttribute("data-volt", "bold")
  root().querySelectorAll<HTMLElement>(".rf-home-banner-art").forEach((art) => { art.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 810 } as DOMRect) })
  root().insertAdjacentHTML("beforeend", `<div class="rf-hero-controls"><div class="rf-hero-dots"></div><span data-volt-layer><svg><path></path><path></path><path></path></svg></span></div>
    <div class="rf-hero-edge" data-volt-edge="13.5,2 5,13.2 10.6,13.2 9.6,22"><div class="rf-hero-rim"><svg>${[0, 1, 2].map(() => `<g class="rf-cut-frame"><path></path><path></path></g>`).join("")}${"<path class=\"rf-cut-spark\"></path>".repeat(8)}</svg></div></div>`)
  const dots = root().querySelector(".rf-hero-dots")!
  ;[0, 1, 2].forEach((i) => dots.appendChild(dot(i)))
  clean = mountHeroSlider(root())
  const edge = root().querySelector<HTMLElement>(".rf-hero-edge")!
  const frame = () => edge.querySelector(".rf-cut-frame path")!.getAttribute("d")
  dot(1).click()
  await settle()
  const first = frame()
  expect(edge.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 288 810")
  expect(first).toMatch(/^M162 0L/)
  expect(edge.style.getPropertyValue("--cut-flick")).toMatch(/^\d+ms$/)
  expect(edge.querySelectorAll(".rf-cut-spark[d^='M']").length).toBeGreaterThanOrEqual(5)
  dot(2).click()
  await settle()
  expect(frame()).not.toBe(first)
})

it("draws no cut edge with reduced motion", async () => {
  reduced = true
  root().setAttribute("data-volt", "subtle")
  root().insertAdjacentHTML("beforeend", `<div class="rf-hero-controls"><span data-volt-layer><svg><path></path><path></path><path></path></svg></span></div>
    <div class="rf-hero-edge" data-volt-edge="13.5,2 5,13.2 10.6,13.2 9.6,22"><div class="rf-hero-rim"><svg><g class="rf-cut-frame"><path></path></g></svg></div></div>`)
  clean = mountHeroSlider(root())
  dot(1).click()
  await settle()
  expect(root().hasAttribute("data-cut")).toBe(false)
  expect(root().querySelector(".rf-cut-frame path")!.hasAttribute("d")).toBe(false)
})

it("pauses a running cut while the tab is hidden and resumes it in step, never finishing it behind the shopper's back", async () => {
  const hidden = (value: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value })
    document.dispatchEvent(new Event("visibilitychange"))
  }
  // No electricity layer: the cut still runs at level 2, and the pause must not depend on the arcs.
  clean = mountHeroSlider(root())
  dot(1).click()
  await settle()
  expect(root().dataset.cut).toBe("next")
  expect(root().querySelector(".rf-slider-outgoing")).not.toBeNull()
  hidden(true)
  expect(root().hasAttribute("data-volt-paused")).toBe(true)
  // Mid-transition and hidden: the choreography stays exactly where it was.
  expect(root().dataset.cut).toBe("next")
  expect(root().querySelector(".rf-slider-outgoing")).not.toBeNull()
  expect(root().querySelectorAll("[data-hero-slide]")[1].classList.contains("rf-cut-in")).toBe(true)
  hidden(false)
  expect(root().hasAttribute("data-volt-paused")).toBe(false)
  // Back in view, the same cut is still running and ends on its own wipe.
  expect(root().dataset.cut).toBe("next")
  track().dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName: "rf-hero-cut" }))
  expect(root().hasAttribute("data-cut")).toBe(false)
  expect(root().querySelector(".rf-slider-outgoing")).toBeNull()
  // Hidden after the cut ended: nothing is left half drawn and the flag clears on return.
  hidden(true)
  hidden(false)
  expect(root().hasAttribute("data-volt-paused")).toBe(false)
  clean()
  hidden(true)
  expect(root().hasAttribute("data-volt-paused")).toBe(false)
  hidden(false)
})

describe("review-slider-electric-4: the cut arc never shows beside focused incoming copy", () => {
  const withEdge = (volt: "subtle" | "bold") => {
    root().setAttribute("data-volt", volt)
    root().querySelectorAll<HTMLElement>(".rf-home-banner-art").forEach((art) => { art.getBoundingClientRect = () => ({ left: 0, top: 0, width: 375, height: 560 } as DOMRect) })
    root().insertAdjacentHTML("beforeend", `<div class="rf-hero-edge" data-volt-edge="13.5,2 5,13.2 10.6,13.2 9.6,22"><div class="rf-hero-rim"><svg class="rf-cut-arc"><g class="rf-cut-frame"><path></path></g><path class="rf-cut-spark"></path></svg></div></div>`)
  }
  const action = (i: number) => root().querySelectorAll<HTMLAnchorElement>("[data-hero-slide] a")[i]
  const land = () => track().dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName: "rf-hero-cut" }))

  it.each([["subtle", "ArrowRight"], ["bold", "ArrowRight"], ["subtle", "ArrowLeft"], ["bold", "ArrowLeft"]] as const)(
    "suppresses the arc when %s navigation with %s starts from the focused slide action",
    async (volt, key) => {
      withEdge(volt)
      clean = mountHeroSlider(root())
      if (key === "ArrowLeft") { dot(1).click(); await settle(); land() }
      const from = key === "ArrowLeft" ? 1 : 0, to = key === "ArrowLeft" ? 0 : 1
      action(from).focus()
      action(from).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
      await settle()
      // The cut still runs (wipe timing unchanged) and the incoming action has focus at once.
      expect(root().dataset.cut).toBe(key === "ArrowLeft" ? "previous" : "next")
      expect(document.activeElement).toBe(action(to))
      expect(root().hasAttribute("data-cut-focus")).toBe(true)
      land()
      expect(root().hasAttribute("data-cut-focus")).toBe(false)
    },
  )

  it.each(["subtle", "bold"] as const)("suppresses the arc (%s) as soon as focus enters the incoming copy during a cut", async (volt) => {
    withEdge(volt)
    clean = mountHeroSlider(root())
    dot(1).click()
    await settle()
    expect(root().dataset.cut).toBe("next")
    // A pointer or arrow-button change: focus stays outside the copy, so the arc draws.
    expect(root().hasAttribute("data-cut-focus")).toBe(false)
    action(1).focus()
    expect(root().hasAttribute("data-cut-focus")).toBe(true)
    // Focus moving back out keeps the arc suppressed for the rest of this cut; the next cut starts clean.
    dot(1).focus()
    expect(root().hasAttribute("data-cut-focus")).toBe(true)
    land()
    expect(root().hasAttribute("data-cut-focus")).toBe(false)
    dot(2).click()
    await settle()
    expect(root().dataset.cut).toBe("next")
    expect(root().hasAttribute("data-cut-focus")).toBe(false)
  })

  it("does not mark focus outside a running cut", () => {
    withEdge("bold")
    clean = mountHeroSlider(root())
    action(0).focus()
    expect(root().hasAttribute("data-cut-focus")).toBe(false)
  })
})
