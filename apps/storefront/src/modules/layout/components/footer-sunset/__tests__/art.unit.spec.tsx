import fs from "node:fs"
import path from "node:path"
import { gzipSync } from "node:zlib"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { STICKER_BOLT_PATH, STICKER_FILL, STICKER_INK } from "@modules/common/icons/sticker"
import FooterSunset, { FOOTER_SUNSET_ACCENT_COUNT, FOOTER_SUNSET_GRID, FOOTER_SUNSET_HORIZON, PRE_ROLL } from "../index"
import { SUNSET_POINTER_INIT, SUNSET_POINTER_MARKUP } from "../pointer"

const html = renderToStaticMarkup(<FooterSunset />)
const storefront = path.resolve(__dirname, "../../../../../..")
const shell = fs.readFileSync(path.join(storefront, "src/styles/original/shell.css"), "utf8")
// Keep this contract inside the artwork block when other footer styles are appended.
const cssEnd = shell.indexOf("/* End footer sunset */")
if (cssEnd < 0) throw new Error("Missing footer sunset stylesheet boundary")
const css = shell.slice(shell.indexOf("Footer sunset (modules"), cssEnd)
const accents = Array.from(html.matchAll(/<div class="rf-sunset-float"([^>]*)><div class="rf-sunset-accent" data-kind="(\w+)"/g)).map((m) => ({ kind: m[2], rest: m[1] }))

describe("footer sunset: on-brand artwork", () => {
  it("keeps the scene tokens and limits literal colours to the approved 3D logo palette", () => {
    const hexes = Array.from(html.matchAll(/#[0-9a-fA-F]{3,8}\b/g)).map((m) => m[0].toLowerCase())
    const approved = [STICKER_FILL, STICKER_INK, "#ff9bd5", "#d1499b", "#b32b80", "#ffd6ee"].map((c) => c.toLowerCase())
    for (const hex of hexes) expect(approved).toContain(hex)
    const cssHexes = Array.from(css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)).map((m) => m[0].toLowerCase())
    for (const hex of cssHexes) expect(["#a8287a", "#2c0820", "#d1499b", "#ffd6ee"]).toContain(hex)
    expect(css).not.toMatch(/\brgba?\(|\bhsla?\(/)
    for (const colour of css.match(/oklch\([^)]*\)/g) ?? []) expect(colour).toMatch(/^oklch\(var\(--rf-(band|brand|action|action-fg)\)/)
  })

  it("keeps the sky flat and adds only the approved logo face to the ground's vector gradients", () => {
    const gradients = Array.from(html.matchAll(/<(linear|radial)Gradient id="([\w-]+)"/g)).map((m) => m[2])
    expect(gradients.sort()).toEqual(["rf-sunset-face", "rf-sunset-far", "rf-sunset-foot"])
    expect(css).toMatch(/\.rf-sunset \{[^}]*background: oklch\(var\(--rf-band\)\);/)
    expect(html).not.toMatch(/<img|<image|<canvas|<script/)
  })

  it("cuts the bands across the lower part of the mark, thin where they appear and thick toward the horizon", () => {
    const steps = Array.from(html.matchAll(/class="rf-sunset-cut" style="--p:([\d.]+)"/g)).map((m) => Number(m[1]))
    expect(steps).toEqual([...steps].sort((x, y) => x - y))
    for (const p of steps) {
      expect(p).toBeGreaterThan(0)
      expect(p).toBeLessThan(1)
    }
    // Placed from --p, and the live loop travels the same path, so the still is one frame of the motion.
    const rest = css.match(/\.rf-sunset-cut \{[^}]*top: (\d+)%;[^}]*transform: translate3d\(0, calc\(var\(--p\) \* (\d+)%\), 0\) scaleY\(calc\(([\d.]+) \+ var\(--p\) \* ([\d.]+)\)\);/)
    expect(rest).not.toBeNull()
    expect(Number(rest![1])).toBeGreaterThanOrEqual(55) // below the middle of the letters, never over their tops
    expect(Number(rest![3]) + Number(rest![4])).toBeCloseTo(1, 5)
    const loop = css.match(/@keyframes rf-sunset-band \{[\s\S]*?scaleY\(([\d.]+)\)[\s\S]*?translate3d\(0, (\d+)%, 0\) scaleY\(1\)/)
    expect(loop?.[1]).toBe(rest![3])
    expect(loop?.[2]).toBe(rest![2])
  })

  it("draws the pre-roll as a cone with a twisted tip and a paper crutch: no filter band, nothing lit", () => {
    const art = html.match(/<svg viewBox="0 0 112 34"[^>]*><g class="rf-sunset-sticker" data-fill="paper">([\s\S]*?)<\/g><\/svg>/)
    expect(art).not.toBeNull()
    const parts = Array.from(art![1].matchAll(/data-part="(\w+)"/g)).map((m) => m[1])
    expect(parts).toEqual(["twist", "cone", "crutch"])
    // A cone: the far end is more than twice as tall as the mouth end (a cigarette is a straight tube).
    const cone = PRE_ROLL.cone.match(/^M([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)C[\s\S]*L([\d.]+) ([\d.]+)A/)
    expect(cone).not.toBeNull()
    const [mouthX, mouthTop, wideX, wideTop, , mouthBottom] = cone!.slice(1).map(Number)
    const mouth = mouthBottom - mouthTop
    const wide = 2 * (17 - wideTop)
    expect(wideX - mouthX).toBeGreaterThan(60)
    expect(mouth).toBeCloseTo(PRE_ROLL.mouth * 2, 5)
    expect(wide).toBeCloseTo(PRE_ROLL.wide * 2, 5)
    expect(wide / mouth).toBeGreaterThan(2.5)
    // The wide end is closed by a twist that reaches past the cone, never a flat cut.
    const twistXs = Array.from(PRE_ROLL.twist.matchAll(/(\d+(?:\.\d+)?) \d/g)).map((m) => Number(m[1]))
    expect(Math.max(...twistXs)).toBeGreaterThan(wideX + 15)
    // No coloured band anywhere: no tip element, no part filled with the sticker yellow or a magenta token.
    expect(html).not.toContain('data-fill="tip"')
    expect(css).not.toMatch(/data-fill="tip"/)
    const crutch = css.match(/path\[data-part="crutch"\] \{ fill: ([^;]+); \}/)
    expect(crutch?.[1]).toBe("color-mix(in oklab, oklch(var(--rf-action-fg)) 88%, var(--rf-sunset-ink))")
    expect(css.match(/data-part="[^"]+"\] \{[^}]*\}/g)?.join("")).not.toMatch(/yellow|--rf-brand|--rf-action\)/)
    // The crutch is short (under a quarter of the cone) and carries faint roll lines; the seam and the fold are lines too.
    expect(Number(PRE_ROLL.crutch.match(/^M[\d.]+ [\d.]+ ([\d.]+)/)?.[1])).toBeLessThan(mouthX + (wideX - mouthX) / 4)
    expect(art![1].split('data-line=""').length - 1).toBe(3)
    expect(css).toMatch(/\.rf-sunset-sticker path\[data-line\] \{[^}]*fill: none;[^}]*opacity: 0\.5;/)
  })

  it("uses the shared sticker bolt for every bolt, and one sticker family for the leaf and the unlit pre-roll", () => {
    const bolts = accents.filter((a) => a.kind === "bolt").length
    expect(bolts).toBeGreaterThanOrEqual(2)
    expect(bolts).toBeLessThanOrEqual(4)
    expect(html.split(`d="${STICKER_BOLT_PATH}" fill="${STICKER_FILL}" stroke="${STICKER_INK}"`).length - 1).toBe(bolts)
    expect(accents.length).toBe(FOOTER_SUNSET_ACCENT_COUNT)
    expect(accents.length).toBeLessThanOrEqual(6)
    expect(accents.map((a) => a.kind)).toEqual(expect.arrayContaining(["leaf", "preroll"]))
    expect(html).not.toMatch(/flame|ember|smoke|vapou?r/i)
    expect(css).not.toMatch(/flame|ember|smoke|vapou?r/i)
  })

  it("art-directs the phone: two accents are left out and the rest get their own placement", () => {
    expect(accents.filter((a) => a.rest.includes('data-phone="off"')).length).toBe(2)
    expect(accents.filter((a) => a.rest.includes("--mx:")).length).toBe(accents.length - 2)
    expect(css).toMatch(/@media \(max-width: 47\.9375rem\)[\s\S]*rf-sunset-float\[data-phone="off"\] \{ display: none; \}/)
  })
})

describe("footer sunset: 2.5D depth without a 3D engine", () => {
  it("places the layers at different depths inside one perspective box, behind and in front of the horizon plane", () => {
    const behind = Array.from(html.matchAll(/<div class="rf-sunset-depth" style="--z:(-?[\d.]+)"/g)).map((m) => Number(m[1]))
    expect(new Set(behind).size).toBeGreaterThanOrEqual(5)
    for (const z of behind) expect(z).toBeGreaterThan(0)
    // Every accent floats in front of the horizon plane, on its own small plane, at more than one depth.
    const front = accents.map((a) => Number(a.rest.match(/--z:(-?[\d.]+)/)?.[1]))
    expect(front.length).toBe(FOOTER_SUNSET_ACCENT_COUNT)
    for (const z of front) expect(z).toBeLessThan(0)
    expect(new Set(front).size).toBeGreaterThanOrEqual(3)
    expect(css).toMatch(/\.rf-sunset-stage \{[^}]*perspective: calc\(var\(--u\) \* var\(--p\)\);/)
    expect(css).toMatch(/\.rf-sunset-tilt,\s*\.rf-sunset-world \{[^}]*transform-style: preserve-3d;/)
  })

  it("makes the floor a real tilted plane hinged on the horizon, which is also the vanishing point", () => {
    expect(html).toMatch(/<div class="rf-sunset-floor"><div class="rf-sunset-glide"><svg[^>]*class="rf-sunset-flow"/)
    const horizon = `${(FOOTER_SUNSET_HORIZON * 100).toFixed(4)}%`
    expect(horizon).toBe("69.1667%")
    expect(css).toMatch(new RegExp(`perspective-origin: 50% ${horizon.replace(".", "\\.")}`))
    expect(css).toMatch(new RegExp(`\\.rf-sunset-floor \\{[^}]*top: ${horizon.replace(".", "\\.")};[^}]*transform: rotateX\\(75deg\\)`))
  })

  it("prints its one initializer once, inline, as the wrapper's last child, small and safe inside its attribute", () => {
    // No script element at all: the initializer is the load handler of an empty style element, so it also runs when
    // React mounts the footer in the browser (a script element created there never runs).
    expect(html).not.toContain("<script")
    expect(Array.from(html.matchAll(/ on[a-z]+=/g))).toHaveLength(1)
    expect(html).toMatch(/^<input [^>]*><div class="rf-sunset"/)
    expect(html.endsWith(`<span hidden="">${SUNSET_POINTER_MARKUP}</span></div>`)).toBe(true)
    expect(SUNSET_POINTER_MARKUP).toBe(`<style onload='(${SUNSET_POINTER_INIT})(this.parentNode.parentNode)'></style>`)
    expect(SUNSET_POINTER_INIT).not.toMatch(/['&<>]/)
    expect(SUNSET_POINTER_MARKUP.length).toBeLessThanOrEqual(800)
    expect(gzipSync(SUNSET_POINTER_MARKUP).length).toBeLessThanOrEqual(450)
  })

  it("uses no canvas, WebGL or 3D library", () => {
    const dir = path.resolve(__dirname, "..")
    const source = ["index.tsx", "pointer.ts"].map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n")
    expect(source).not.toMatch(/<canvas|getContext|webgl|from "three|requestAnimationFrame\(\s*function loop/i)
    expect(Array.from(source.matchAll(/from "([^"]+)"/g)).map((m) => m[1]).sort()).toEqual(["./pointer", "@modules/common/icons/sticker", "react"])
  })

  it("moves only transform and opacity, and promotes the scroll layers only while live", () => {
    const frames = css.match(/@keyframes [\w-]+ \{[\s\S]*?\n\}/g) ?? []
    expect(frames.length).toBeGreaterThanOrEqual(12)
    for (const frame of frames) {
      const properties = Array.from(frame.matchAll(/([a-z-]+):/g)).map((m) => m[1])
      expect(properties.length).toBeGreaterThan(0)
      for (const property of properties) expect(["transform", "opacity"]).toContain(property)
    }
    expect(css.match(/will-change/g)?.length).toBe(1)
    expect(css).toMatch(/\.rf-sunset\[data-live\] :is\([^)]*\) \{\s*will-change: transform;/)
    expect(css).not.toMatch(/brightness\(/)
    // The glow's blur and accents' drop shadow are static; keyframes above cannot change either.
    expect(css.match(/filter:/g)?.length).toBe(2)
  })
})

describe("footer sunset: the scene moves on its own, and stands still when asked", () => {
  const scrollStart = css.indexOf("@supports (animation-timeline: view())")
  const ambientStart = css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  .rf-sunset[data-live]")
  const reduceStart = css.indexOf("@media (prefers-reduced-motion: reduce)")
  const ambient = css.slice(ambientStart, reduceStart)
  const reduce = css.slice(reduceStart, scrollStart)
  const scroll = css.slice(scrollStart, css.indexOf("@keyframes"))
  const rules = Array.from(ambient.matchAll(/\n  (\.[^{\n]+) \{/g)).map((m) => m[1])

  it("keeps every animation inside the two motion blocks, both closed to reduced motion", () => {
    expect(ambientStart).toBeGreaterThan(0)
    expect(reduceStart).toBeGreaterThan(ambientStart)
    expect(scrollStart).toBeGreaterThan(reduceStart)
    expect(scroll).toMatch(/^@supports \(animation-timeline: view\(\)\) \{\s*@media \(prefers-reduced-motion: no-preference\)/)
    const outside = css.slice(0, ambientStart) + css.slice(css.indexOf("@keyframes"))
    expect(outside).not.toMatch(/animation(-name|-timeline|-range|-delay)?:/)
    expect(outside.match(/transition:/g)?.length).toBe(1)
    expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\) and \(prefers-reduced-motion: no-preference\) \{\s*\.rf-sunset-tilt \{[^}]*transition:/)
    // Scroll-linked motion never loops; only the ambient block does.
    expect(scroll).not.toContain("infinite")
  })

  it("shows the finished still with reduced motion: an explicit rule switches every animation and transition off", () => {
    expect(reduce).toMatch(/^@media \(prefers-reduced-motion: reduce\) \{\s*\.rf-sunset \* \{\s*animation: none !important;\s*transition: none !important;\s*\}\s*\}/)
    // The still is complete without any animation: bands are placed, halos and stars are visible, nothing starts hidden.
    const base = css.slice(0, ambientStart)
    expect(base).not.toMatch(/opacity: 0;/)
    expect(base).toMatch(/\.rf-sunset-cut \{[^}]*transform:/)
  })

  it("animates every part of the scene while the footer is near the viewport, and only then", () => {
    expect(rules.length).toBeGreaterThanOrEqual(10)
    for (const rule of rules) expect(rule.startsWith(".rf-sunset[data-live] ")).toBe(true)
    const part = (selector: string) => {
      const index = ambient.indexOf(`\n  .rf-sunset[data-live] ${selector} {`)
      expect(index).toBeGreaterThan(-1)
      return ambient.slice(index, ambient.indexOf("}", index))
    }
    // Sun: bands travel down, the glow breathes. Grid: flows. Stars: twinkle. Clouds: drift. Mountains: rim shimmer.
    expect(part(".rf-sunset-cut")).toMatch(/animation: rf-sunset-band \d+s linear calc\(var\(--p\) \* -\d+s\) infinite/)
    expect(part(".rf-sunset-halo")).toMatch(/animation: rf-sunset-pulse [\d.]+s ease-in-out infinite alternate/)
    expect(part(".rf-sunset-flow")).toMatch(/animation: rf-sunset-flow [\d.]+s linear infinite/)
    expect(part(".rf-sunset-twinkle")).toMatch(/animation: rf-sunset-twinkle var\(--sunset-t\) ease-in-out var\(--sunset-d\) infinite/)
    expect(part(".rf-sunset-waft")).toMatch(/animation: rf-sunset-waft var\(--sunset-t\) ease-in-out var\(--sunset-d\) infinite alternate/)
    expect(part(".rf-sunset-shimmer")).toMatch(/animation: rf-sunset-shimmer [\d.]+s ease-in-out infinite alternate/)
    // Leaves and the pre-roll float; bolts strike instead.
    expect(part(".rf-sunset-drift")).toMatch(/animation: rf-sunset-float var\(--sunset-t\) ease-in-out var\(--sunset-d\) infinite/)
    expect(part('.rf-sunset-accent[data-kind="bolt"] .rf-sunset-drift')).toMatch(/animation-name: rf-sunset-strike/)
    for (const name of Array.from(ambient.matchAll(/rf-sunset-[a-z]+(?= [\d.v])|animation-name: (rf-sunset-[a-z]+)/g)).map((m) => m[1] ?? m[0])) {
      expect(css).toContain(`@keyframes ${name} {`)
    }
  })

  it("renders the moving parts as elements of their own, each with its own tempo", () => {
    const count = (needle: string) => html.split(needle).length - 1
    expect(count('class="rf-sunset-twinkle"')).toBeGreaterThanOrEqual(6)
    expect(count('class="rf-sunset-twinkle"')).toBeLessThanOrEqual(12)
    expect(count('class="rf-sunset-halo"')).toBe(2)
    expect(count('class="rf-sunset-layer rf-sunset-waft"')).toBe(4)
    expect(count('class="rf-sunset-layer rf-sunset-shimmer"')).toBe(1)
    expect(count('class="rf-sunset-drift"')).toBe(FOOTER_SUNSET_ACCENT_COUNT)
    // Rim light lives in the shimmer drawing only, so the rock never repaints.
    expect(html).toMatch(/class="rf-sunset-layer rf-sunset-shimmer"[^>]*>(<path[^>]*class="rf-sunset-rim"[^>]*><\/path>)+<\/svg>/)
    const tempos = Array.from(html.matchAll(/class="rf-sunset-(twinkle|drift|layer rf-sunset-waft)" style="([^"]*)"/g)).map((m) => m[2])
    expect(tempos.length).toBe(count('class="rf-sunset-twinkle"') + 4 + FOOTER_SUNSET_ACCENT_COUNT)
    for (const style of tempos) expect(style).toMatch(/--sunset-t:[\d.]+s;--sunset-d:-?[\d.]+s/)
    const drift = Array.from(html.matchAll(/class="rf-sunset-drift" style="--sunset-t:([\d.]+)s;--sunset-d:(-?[\d.]+)s"/g))
    expect(new Set(drift.map((m) => m[1])).size).toBe(drift.length) // no two accents share a tempo
  })

  it("never strobes: a bolt flashes once per loop, and a loop lasts seconds", () => {
    const strike = css.match(/@keyframes rf-sunset-strike \{[\s\S]*?\n\}/)?.[0] ?? ""
    const dips = Array.from(strike.matchAll(/opacity: ([\d.]+)/g)).map((m) => Number(m[1])).filter((o) => o < 1)
    expect(dips).toHaveLength(1)
    expect(dips[0]).toBeGreaterThanOrEqual(0.4)
    const bolts = Array.from(html.matchAll(/data-kind="bolt"[^>]*><div class="rf-sunset-drift" style="--sunset-t:([\d.]+)s/g)).map((m) => Number(m[1]))
    expect(bolts.length).toBeGreaterThanOrEqual(2)
    // At most three bolts, one flash each per loop of five seconds or more: never more than three flashes in any second.
    expect(bolts.length).toBeLessThanOrEqual(3)
    for (const seconds of bolts) expect(seconds).toBeGreaterThanOrEqual(5)
    const twinkle = Array.from(html.matchAll(/class="rf-sunset-twinkle" style="[^"]*--sunset-t:([\d.]+)s/g)).map((m) => Number(m[1]))
    for (const seconds of twinkle) expect(seconds).toBeGreaterThanOrEqual(3)
  })

  it("slides the grid by whole cells: five with the scroll, one more for the endless flow, all inside the drawing", () => {
    const { height, cell, run } = FOOTER_SUNSET_GRID
    expect(height).toBe(240 + cell * (run + 1))
    const slide = (name: string) => Number(css.match(new RegExp(`@keyframes ${name} \\{[\\s\\S]*?translate3d\\(0, ([\\d.]+)%, 0\\)`))?.[1])
    expect(slide("rf-sunset-glide")).toBeCloseTo(((cell * run) / height) * 100, 3)
    expect(slide("rf-sunset-flow")).toBeCloseTo((cell / height) * 100, 3)
  })
})

describe("footer sunset: the shopper can pause the motion", () => {
  const input = html.match(/<input [^>]*>/g) ?? []
  const control = input[0] ?? ""
  const pauseStart = css.indexOf("/* Pause control")
  const pause = css.slice(pauseStart, css.indexOf("@supports (animation-timeline: view())"))

  it("renders one labelled checkbox outside the hidden artwork, before it, so the stylesheet alone can read its state", () => {
    expect(input).toHaveLength(1)
    expect(control).toMatch(/type="checkbox"/)
    expect(control).toMatch(/class="rf-sunset-pause"/)
    expect(control).toMatch(/aria-label="Pause footer animation"/)
    expect(control).not.toMatch(/aria-hidden|tabindex|hidden|disabled/)
    // A sibling that comes first: the control is not inside the aria-hidden wrapper, and `~` reaches the art from it.
    expect(html.startsWith(control)).toBe(true)
    expect(html.slice(control.length)).toMatch(/^<div class="rf-sunset"[^>]*aria-hidden="true"/)
    expect(html.slice(control.length)).not.toContain("<input")
    // Still no client code: no handler attribute on the control and no new module.
    expect(control).not.toMatch(/ on[a-z]+=/)
  })

  it("pauses every looping part from the checked state, and nothing the shopper drives", () => {
    expect(pauseStart).toBeGreaterThan(0)
    const rule = pause.match(/\.rf-sunset-pause:checked ~ \.rf-sunset :is\(([^)]*)\) \{\s*animation-play-state: paused;\s*\}/)
    expect(rule).not.toBeNull()
    const paused = rule![1].split(",").map((part) => part.trim()).sort()
    // Exactly the elements the ambient block animates.
    const ambient = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  .rf-sunset[data-live]"), css.indexOf("@media (prefers-reduced-motion: reduce)"))
    const looping = Array.from(new Set(Array.from(ambient.matchAll(/\n  \.rf-sunset\[data-live\] [^{]*?(\.rf-sunset-[a-z]+)(?:\[[^\]]*\])* \{[^}]*animation/g)).map((m) => m[1]))).sort()
    expect(looping.length).toBeGreaterThanOrEqual(7)
    expect(paused).toEqual(looping)
    // The scroll-linked layers are driven by the shopper's own scrolling and are never paused or re-listed.
    for (const layer of [".rf-sunset-world", ".rf-sunset-sun", ".rf-sunset-cloud", ".rf-sunset-glide", ".rf-sunset-accent"]) expect(paused).not.toContain(layer)
  })

  it("is a 44 px target on the art's lower corner, shown only on keyboard focus, and absent when nothing loops", () => {
    const face = pause.match(/\n\.rf-sunset-pause \{[^}]*\}/)
    expect(face).not.toBeNull()
    expect(face![0]).toMatch(/min-width: 2\.75rem;/)
    expect(face![0]).toMatch(/min-height: 2\.75rem;/)
    expect(face![0]).toMatch(/position: absolute;/)
    expect(face![0]).toMatch(/z-index: 1;/)
    expect(face![0]).toMatch(/border-radius: var\(--rf-radius-btn\);/)
    expect(face![0]).not.toMatch(/opacity|visibility|clip/)
    // Owner decision 2026-12-03: not drawn on the art; it appears only while it has keyboard focus and a pointer never meets it.
    expect(pause).toMatch(/\.rf-sunset-pause:not\(:focus-visible\) \{\s*opacity: 0;\s*pointer-events: none;\s*\}/)
    expect(pause).not.toMatch(/display: none;[^}]*\}\s*\.rf-sunset-pause::before/)
    // The control sits inside the art's own height: one figure for both.
    expect(css).toMatch(/\.rf-sunset,\n\.rf-sunset-pause \{\s*--sunset-h: clamp\(17rem, 33\.333vw, 40rem\);/)
    expect(css).toMatch(/\.rf-sunset \{[^}]*height: var\(--sunset-h\);/)
    expect(face![0]).toMatch(/top: calc\(var\(--sunset-h\) - 3\.5rem\);/)
    // Two glyphs drawn with borders (they survive forced colours): pause bars, and a play triangle once paused.
    expect(pause).toMatch(/\.rf-sunset-pause::before \{/)
    expect(pause).toMatch(/\.rf-sunset-pause:checked::before \{/)
    // Reduced motion has nothing to pause, so the control is not offered.
    expect(pause).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.rf-sunset-pause \{\s*display: none;/)
    expect(pause).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|gradient|blur\(/i)
  })
})
