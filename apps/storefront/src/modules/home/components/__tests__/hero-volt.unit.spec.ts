/** @jest-environment jsdom */
import { readFileSync } from "fs"
import { join } from "path"
import { mountVolt, voltArc, voltFork, VOLT_MID } from "../hero-volt"
import { heroVolt, HERO_VOLT_INTENSITY } from "@lib/content/hero-volt"

const points = (d: string) => d.split(/[ML]/).filter(Boolean).map((pair) => pair.trim().split(" ").map(Number))
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647)

describe("electricity switch", () => {
  it("uses the bold variant (owner decision 76) and renders only on the level 2 browsing layer", () => {
    expect(HERO_VOLT_INTENSITY).toBe("bold")
    expect(heroVolt("2")).toBe("bold")
    expect(heroVolt("2", "subtle")).toBe("subtle")
    expect(heroVolt("2", "bold")).toBe("bold")
    expect(heroVolt("1")).toBeNull()
    expect(heroVolt("1", "bold")).toBeNull()
  })
})

describe("arc geometry stays inside the controls row", () => {
  it.each([[22, 154], [330, 66], [22, 66], [100, 100]])("from %p to %p: every point between the ends and within the amplitude", (a, b) => {
    for (let seed = 1; seed < 40; seed++) {
      const pts = points(voltArc(a, b, VOLT_MID, 9, seeded(seed)))
      expect(pts[0]).toEqual([a, VOLT_MID])
      expect(pts[pts.length - 1]).toEqual([b, VOLT_MID])
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(Math.min(a, b))
        expect(x).toBeLessThanOrEqual(Math.max(a, b))
        expect(Math.abs(y - VOLT_MID)).toBeLessThanOrEqual(9)
      }
    }
  })

  it("keeps forks within their reach so they never leave the 44 px row", () => {
    for (let seed = 1; seed < 40; seed++) {
      for (const side of [-1, 1] as const) {
        for (const [x, y] of points(voltFork(100, VOLT_MID, 14, side, seeded(seed)))) {
          expect(Math.abs(x - 100)).toBeLessThanOrEqual(14)
          expect(y).toBeGreaterThanOrEqual(VOLT_MID - 14)
          expect(y).toBeLessThanOrEqual(VOLT_MID + 14)
          expect(y).toBeGreaterThanOrEqual(0)
          expect(y).toBeLessThanOrEqual(44)
        }
      }
    }
  })
})

describe("runtime", () => {
  const rect = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 44, height: 44, x: left, y: 0, toJSON: () => ({}) }) as DOMRect
  const build = (volt?: string) => {
    document.body.innerHTML = `<section data-home-hero ${volt ? `data-volt="${volt}"` : ""}>
      <div data-hero-slide id="s0"></div><div data-hero-slide id="s1"></div>
      <div class="rf-hero-controls"><div class="rf-hero-dots">${[0, 1, 2].map((i) => `<button data-hero-dot="${i}"></button>`).join("")}</div>
      ${volt ? `<span data-volt-layer aria-hidden="true"><svg><path></path><path></path><path></path></svg></span>` : ""}</div></section>`
    const hero = document.querySelector<HTMLElement>("[data-home-hero]")!
    const row = hero.querySelector<HTMLElement>(".rf-hero-controls")!
    row.getBoundingClientRect = () => rect(100, 200)
    hero.querySelector<HTMLElement>(".rf-hero-dots")!.getBoundingClientRect = () => rect(144, 132)
    hero.querySelectorAll<HTMLElement>("[data-hero-dot]").forEach((dot, i) => { dot.getBoundingClientRect = () => rect(144 + i * 44, 44) })
    Object.defineProperty(row, "offsetWidth", { value: 200 })
    return hero
  }
  const dot = (i: number) => document.querySelector<HTMLElement>(`[data-hero-dot="${i}"]`)!

  it("does nothing without the electricity layer (level 1)", () => {
    const hero = build()
    const events = new AbortController()
    const { charge } = mountVolt(hero, () => dot(1), events.signal)
    charge(dot(0), document.getElementById("s1")!)
    expect(hero.querySelector("[data-volt-run], [data-volt-arrive]")).toBeNull()
    events.abort()
  })

  it("places the charged bolt on the current dot and draws the arc from the old dot to the new one", () => {
    const hero = build("subtle")
    const events = new AbortController()
    let active = 0
    const { charge } = mountVolt(hero, () => dot(active), events.signal)
    const layer = hero.querySelector<HTMLElement>("[data-volt-layer]")!
    expect(layer.style.getPropertyValue("--volt-x")).toBe("66px")
    active = 2
    charge(dot(0), document.getElementById("s1")!)
    expect(layer.style.getPropertyValue("--volt-x")).toBe("154px")
    const [glow, core] = Array.from(layer.querySelectorAll("path"))
    expect(core.getAttribute("d")).toBe(glow.getAttribute("d"))
    const pts = points(core.getAttribute("d")!)
    expect(pts[0]).toEqual([66, VOLT_MID])
    expect(pts[pts.length - 1]).toEqual([154, VOLT_MID])
    expect(layer.hasAttribute("data-volt-run")).toBe(true)
    expect(document.getElementById("s1")!.hasAttribute("data-volt-arrive")).toBe(true)
    charge(dot(2), document.getElementById("s0")!)
    expect(document.querySelectorAll("[data-volt-arrive]")).toHaveLength(1)
    events.abort()
  })

  it("does not fire while the tab is hidden (the controller pauses the running cut as a whole)", () => {
    const hero = build("bold")
    const events = new AbortController()
    const { charge } = mountVolt(hero, () => dot(1), events.signal)
    Object.defineProperty(document, "hidden", { configurable: true, value: true })
    charge(dot(0), document.getElementById("s1")!)
    expect(hero.querySelector("[data-volt-run]")).toBeNull()
    Object.defineProperty(document, "hidden", { configurable: true, value: false })
    events.abort()
  })
})

describe("stylesheet contract", () => {
  const shell = readFileSync(join(__dirname, "../../../../styles/original/shell.css"), "utf8")
  const block = shell.slice(shell.indexOf("/* Slider electricity"), shell.indexOf("/* End slider electricity */"))
  const motion = block.slice(block.indexOf("@media (prefers-reduced-motion: no-preference)"))

  it("animates only transform, opacity and stroke-dashoffset", () => {
    const frames = Array.from(block.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\}\s*\}/g)).map((m) => m[1])
    expect(frames.length).toBeGreaterThan(0)
    const props = new Set(frames.flatMap((body) => Array.from(body.matchAll(/([a-z-]+)\s*:/g)).map((m) => m[1])))
    expect(Array.from(props).every((p) => ["transform", "opacity", "stroke-dashoffset"].includes(p))).toBe(true)
  })

  it("keeps every animation inside the no-reduced-motion block and pauses it when the tab is hidden", () => {
    const outside = block.slice(0, block.indexOf("@media (prefers-reduced-motion: no-preference)"))
    expect(outside).not.toMatch(/animation\s*:/)
    expect(motion).toMatch(/\[data-volt-paused\][^{]*\{[^}]*animation-play-state:\s*paused !important/)
  })

  it("never loops: every animation has a finite iteration count", () => {
    expect(block).not.toMatch(/infinite/)
  })

  it("draws with the shared sticker colours handed over by the component, never a new colour", () => {
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(block).toMatch(/var\(--volt-fill\)/)
  })
})
