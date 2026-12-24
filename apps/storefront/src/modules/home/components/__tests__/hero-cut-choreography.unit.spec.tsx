import { readFileSync } from "fs"
import { join } from "path"
import postcss, { type Rule } from "postcss"
import { JSDOM } from "jsdom"
import type { AnchorHTMLAttributes } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import HomeHero from "../home-hero"
import { HOME_SLIDES } from "@lib/content/home-slides"
import motionTokens from "../../../../../motion.tokens"

jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}))
jest.mock("@modules/layout/components/hero-header-state", () => ({ __esModule: true, default: () => null }))

const css = readFileSync(join(__dirname, "../../../../styles/original/shell.css"), "utf8")
const root = postcss.parse(css)
const ms = (value: string) => parseFloat(value)
const tokens = (motionTokens as { duration: Record<string, string> }).duration
/** The slide-change cut lasts --rf-dur-long + --rf-dur-base (shell.css --rf-hero-cut-duration). */
const CUT = ms(tokens.long) + ms(tokens.base)

/** Every rule that runs an animation (shorthand or name, never "none"), with its selector split into parts. */
const animating = (() => {
  const found: { selector: string; value: string }[] = []
  root.walkRules((rule: Rule) => {
    if (rule.parent?.type === "atrule" && (rule.parent as { name: string }).name === "keyframes") return
    rule.walkDecls(/^animation(-name)?$/, (decl) => {
      if (decl.value.trim() !== "none") rule.selectors.forEach((selector) => found.push({ selector, value: decl.value }))
    })
  })
  return found
})()
const pauseSelectors = (() => {
  const found: string[] = []
  root.walkDecls("animation-play-state", (decl) => {
    if (decl.value.trim() === "paused" && decl.important) found.push(...(decl.parent as Rule).selectors)
  })
  return found
})()

let document: Document
/** The level 2 hero in the middle of a slide change: the state hero-slider-controller and hero-volt build. */
function midCut(direction: "next" | "previous", volt: "subtle" | "bold") {
  document = new JSDOM(`<main data-rf-arcade="2">${renderToStaticMarkup(<HomeHero slides={HOME_SLIDES} volt={volt} />)}</main>`, { url: "https://example.com/us" }).window.document
  const hero = document.querySelector<HTMLElement>("[data-home-hero]")!
  const slides = Array.from(hero.querySelectorAll<HTMLElement>("[data-hero-slide]"))
  const outgoing = slides[0].cloneNode(true) as HTMLElement
  outgoing.className = "rf-slider-outgoing"
  outgoing.removeAttribute("data-hero-slide")
  hero.insertBefore(outgoing, hero.querySelector("[data-hero-track]"))
  hero.dataset.cut = direction
  slides[1].classList.add("rf-cut-in")
  slides[1].setAttribute("data-volt-arrive", "")
  hero.querySelector("[data-volt-layer]")!.setAttribute("data-volt-run", "")
  hero.setAttribute("data-volt-paused", "")
  return hero
}

describe("hiding the tab pauses the complete cut choreography", () => {
  it("pauses with !important, so no more specific animation shorthand can resume a part of it", () => {
    expect(pauseSelectors.length).toBeGreaterThan(0)
    expect(pauseSelectors.every((selector) => selector.includes("[data-volt-paused]"))).toBe(true)
  })

  it.each([["next", "subtle"], ["next", "bold"], ["previous", "subtle"], ["previous", "bold"]] as const)(
    "covers every animated element of a %s cut (%s)",
    (direction, volt) => {
      const hero = midCut(direction, volt)
      const animated = new Set<Element>()
      // Every animating rule that can reach the slider (its hero, slides, copy, cut edge or electricity).
      for (const { selector } of animating.filter(({ selector }) => /rf-hero|rf-cut|rf-volt|rf-home|rf-slider|data-cut|data-volt|data-hero|hero-shop-now/.test(selector))) {
        let matches: Element[] = []
        try { matches = Array.from(document.querySelectorAll(selector)) } catch { continue }
        matches.filter((element) => hero.contains(element)).forEach((element) => animated.add(element))
      }
      // The whole choreography is there: the travelling edge, wipe, depth moves, copy in and out, arcs and sparks.
      for (const part of [".rf-hero-edge", ".rf-cut-in .rf-home-banner-art", ".rf-slider-outgoing .rf-home-banner-art",
        ".rf-cut-in .rf-home-banner-art picture", ".rf-cut-in h2", ".rf-slider-outgoing h1", ".rf-cut-in [data-testid=\"hero-shop-now\"]",
        ".rf-slider-outgoing [data-testid=\"hero-shop-now\"]", ".rf-cut-arc", ".rf-cut-frame", ".rf-cut-spark", ".rf-volt-arc", ".rf-volt-dot"]) {
        expect(Array.from(animated).some((element) => element.matches(part))).toBe(true)
      }
      const unpaused = Array.from(animated).filter((element) => !pauseSelectors.some((selector) => element.matches(selector)))
      expect(unpaused.map((element) => element.getAttribute("class") ?? element.tagName)).toEqual([])
    },
  )
})

describe("the cut arc is gone before the incoming copy appears", () => {
  const keyframes = (name: string) => {
    const found: { offsets: number[]; opacity: string }[] = []
    root.walkAtRules("keyframes", (rule) => {
      if (rule.params !== name) return
      rule.walkRules((frame) => {
        const opacity = frame.nodes.find((node) => node.type === "decl" && node.prop === "opacity") as { value: string } | undefined
        if (opacity) found.push({ offsets: frame.selectors.map((s) => s === "from" ? 0 : s === "to" ? 100 : parseFloat(s)), opacity: opacity.value })
      })
    })
    return found
  }
  // The incoming headline, line and logo (inside the heading) start at --rf-dur-fast (shell.css rf-hero-copy delay).
  const copyStarts = ms(tokens.fast) / CUT * 100

  it("fades the arc (and everything inside it) to zero before the incoming copy starts", () => {
    const frames = keyframes("rf-cut-live")
    const lit = frames.filter((frame) => parseFloat(frame.opacity) > 0).flatMap((frame) => frame.offsets)
    const dark = frames.filter((frame) => parseFloat(frame.opacity) === 0).flatMap((frame) => frame.offsets)
    const lastLit = Math.max(...lit)
    const goneAt = Math.min(...dark.filter((offset) => offset > lastLit))
    expect(goneAt).toBeLessThan(copyStarts)
    expect(dark).toContain(100)
    // It still crackles for a moment: lit for at least 15% of the cut.
    expect(lastLit - Math.min(...lit)).toBeGreaterThanOrEqual(15)
  })

  it("keeps the same timing in both directions and every strength (one arc rule, no override)", () => {
    const arcRules = animating.filter(({ selector }) => /\.rf-cut-arc\b/.test(selector))
    expect(arcRules.map(({ value }) => value.split(" ")[0])).toEqual(["rf-cut-live"])
  })

  it("throws its last spark before the arc is gone", () => {
    const spark = animating.find(({ selector }) => /\.rf-cut-spark\b/.test(selector))!.value
    const [duration, delay] = spark.match(/calc\((?:[^()]|\([^()]*\))*\)/g)!
    const factor = (calc: string) => parseFloat(calc.match(/\*\s*([\d.]+)/)![1])
    // --sd is at most 0.45 (cutArc in hero-volt.ts).
    expect(readFileSync(join(__dirname, "../hero-volt.ts"), "utf8")).toMatch(/delay: round\(random\(\) \* 0\.45 \* 100\) \/ 100/)
    const end = factor(duration) * 100 + factor(delay) * 0.45 * 100
    expect(end).toBeLessThan(copyStarts)
  })

  it("leaves the wipe and the edge's travel unchanged", () => {
    expect(css).toMatch(/@keyframes rf-hero-cut \{ from \{ clip-path: var\(--rf-cut-start\); \} 82%, 90% \{ clip-path: var\(--rf-cut-landing\); \} to \{ clip-path: var\(--rf-cut-end\); \} \}/)
    expect(css).toMatch(/@keyframes rf-hero-edge \{ from \{ transform: translateX\(100%\); \} 82%, 90% \{ transform: translateX\(-8%\); \} to \{ transform: translateX\(-20%\); \} \}/)
  })
})

/** Specificity (ids, classes/attributes/pseudo-classes, elements) of one simple selector list entry, enough for shell.css. */
const specificity = (selector: string) => {
  let s = selector.replace(/\[[^\]]*\]/g, () => " .a ")
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const classes = (s.match(/\.[\w-]+|:(?!:)[\w-]+/g) ?? []).length
  s = s.replace(/[#.:][\w-]+|\([^)]*\)/g, " ")
  const elements = (s.match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length
  return ids * 10000 + classes * 100 + elements
}
/** The winning value of an animation property for an element, by specificity then source order (shell.css only). */
const winning = (element: Element, prop: RegExp, read: (value: string, name: string) => string) => {
  let best: { spec: number; order: number; value: string } | null = null
  let order = 0
  root.walkDecls(prop, (decl) => {
    order++
    const rule = decl.parent as Rule
    if (rule.parent?.type === "atrule" && (rule.parent as { name: string }).name === "keyframes") return
    for (const selector of rule.selectors) {
      let hit = false
      try { hit = element.matches(selector) } catch { hit = false }
      if (!hit) continue
      const spec = specificity(selector)
      if (!best || spec > best.spec || (spec === best.spec && order >= best.order)) best = { spec, order, value: read(decl.value, decl.prop) }
    }
  })
  return (best as { value: string } | null)?.value
}

describe("review-slider-electric-4: keyboard focus and the previous direction", () => {
  it.each(["subtle", "bold"] as const)("hides the arc (%s) while focus is in the incoming copy, whatever the direction", (volt) => {
    for (const direction of ["next", "previous"] as const) {
      const hero = midCut(direction, volt)
      hero.removeAttribute("data-volt-paused")
      const arc = hero.querySelector(".rf-cut-arc")!
      expect(winning(arc, /^display$/, (v) => v)).toBe("block")
      hero.setAttribute("data-cut-focus", "")
      expect(winning(arc, /^display$/, (v) => v)).toBe("none")
    }
  })

  it("lets focused incoming copy appear at once (no delay) while the wipe keeps its timing", () => {
    const hero = midCut("next", "bold")
    hero.setAttribute("data-cut-focus", "")
    const art = hero.querySelector(".rf-cut-in .rf-home-banner-art")!
    expect(winning(art, /^animation(-name)?$/, (v) => v.split(" ")[0])).toBe("rf-hero-cut")
    expect(readFileSync(join(__dirname, "../../../../styles/original/shell.css"), "utf8")).toMatch(/\.rf-cut-in \.rf-home-banner-copy:focus-within :is\(h1, h2, p, a\) \{\s*animation: none;/)
  })

  it.each([["next", "rf-hero-edge"], ["previous", "rf-hero-edge-back"]] as const)("moves the edge (and the arc inside it) on the %s keyframes", (direction, name) => {
    const hero = midCut(direction, "subtle")
    const edge = hero.querySelector(".rf-hero-edge")!
    expect(winning(edge, /^animation(-name)?$/, (v) => v.split(" ")[0])).toBe(name)
    expect(edge.querySelector(".rf-cut-arc")).not.toBeNull()
  })
})
