/**
 * Slider electricity (owner direction 2026-12-05). Decoration only: every element is aria-hidden, never focusable,
 * holds no state and changes no layout. The arc lives inside the controls row (a pack-free, text-free band on every
 * width), the charged bolt marks the current dot and the spark sits on the Shop now corner like the size-chip bolt.
 * Motion is CSS (stroke-dashoffset, transform, opacity) and runs only where the stylesheet allows it (level 2, no
 * reduced motion); this file only draws the arc's shape and restarts the one-shot animations.
 */

/** Vertical centre of the 44 px controls row: the dots' own line. */
export const VOLT_MID = 22

type Random = () => number
type Point = number[]
const round = (n: number) => Math.round(n * 10) / 10
const path = (points: Point[]) => "M" + points.map(([x, y]) => `${round(x)} ${round(y)}`).join("L")
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** Seeded generator (mulberry32): one seed per fire, so a fixed seed reproduces a shape exactly in tests. */
export function voltRandom(seed: number): Random {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let last = 0
/** A fresh seed for every fire, never the previous one, so two consecutive arcs never share a shape. */
const fire = () => { let seed; do seed = (Math.random() * 4294967296) >>> 0; while (seed === last); return voltRandom(last = seed) }

/** A jagged arc from x1 to x2 along y: every point lies between the two ends and within amp of the line. */
export function voltArc(x1: number, x2: number, y: number, amp: number, random: Random = Math.random) {
  const lo = Math.min(x1, x2), hi = Math.max(x1, x2)
  const steps = Math.max(3, Math.round((hi - lo) / (10 + random() * 10)))
  const points = [[x1, y]]
  for (let i = 1; i < steps; i++) {
    const x = clamp(x1 + (x2 - x1) * i / steps + (random() - 0.5) * 6, lo, hi)
    points.push([x, y + (i % 2 ? -1 : 1) * amp * (0.4 + 0.6 * random())])
  }
  points.push([x2, y])
  return path(points)
}

/** A short forked spark leaving (x, y) up (side -1) or down (side 1), never more than reach away on either axis. */
export function voltFork(x: number, y: number, reach: number, side: -1 | 1, random: Random = Math.random) {
  const dx = random() < 0.5 ? -1 : 1
  return path([[x, y], [x + dx * reach * 0.4, y + side * reach * 0.45], [x + dx * reach * 0.15, y + side * reach * 0.7], [x + dx * reach, y + side * reach]])
}

/** 0 to 3 forks at random places between the ends, random sides and lengths up to reach. */
export function voltForks(x1: number, x2: number, y: number, reach: number, random: Random = Math.random) {
  let d = ""
  for (let n = Math.floor(random() * 4); n > 0; n--) {
    d += voltFork(x1 + (x2 - x1) * random(), y, reach * (0.5 + 0.5 * random()), random() < 0.5 ? -1 : 1, random)
  }
  return d
}

/** Three short zigzags somewhere in the charged bolt's 32 x 38 halo box. */
export function voltHalo(random: Random = Math.random) {
  let d = ""
  for (let i = 0; i < 3; i++) {
    let x = 3 + random() * 20, y = 4 + random() * 30, s = random() < 0.5 ? -1 : 1
    const pts = [[x, y]]
    for (let k = 0; k < 3; k++) pts.push([x += 2 + random(), y += (s = -s) * (1.5 + random() * 1.5)])
    d += path(pts)
  }
  return d
}

/** Three rays off the Shop now spark, inside its 12 x 16 box. */
export function voltRays(random: Random = Math.random) {
  let d = ""
  for (let i = 0; i < 3; i++) {
    const y = 2 + i * 5 + random() * 2, len = 3 + random() * 3, a = (random() - 0.5) * 1.1, x = random() * 2
    d += path([[x, y], [x + len * Math.cos(a), clamp(y + len * Math.sin(a), 0, 16)]])
  }
  return d
}

/**
 * The cut-edge arc (owner 2026-12-05: "that line should be electricity"). Drawn in the 20% box that the slide's clip
 * polygon and the edge travel share, in that box's own pixels, so it lies on the bolt cut at every width. Three
 * crackle frames pass every corner of the cut exactly and jitter between them within amp; forks reach at most reach
 * further; sparks fly ahead of the edge and end inside the box. Pure: one seeded random source per fire.
 */
export function cutArc(edge: Point[], w: number, h: number, bold: boolean, random: Random) {
  const bw = w * 0.2
  const amp = Math.min(bold ? 9 : 6, bw / 8), reach = Math.min(bold ? 24 : 16, bw / 3)
  const line = edge.map(([x, y]) => [x / 24 * w * 0.2, (y - 2) / 20 * h])
  const inBox = ([x, y]: Point) => [clamp(x, 0, bw), clamp(y, 0, h)]
  const at = (t: number) => {
    const lens = line.slice(1).map((b, i) => Math.hypot(b[0] - line[i][0], b[1] - line[i][1]))
    let s = t * lens.reduce((a, b) => a + b), i = 0
    while (i < lens.length - 1 && s > lens[i]) s -= lens[i++]
    const a = line[i], b = line[i + 1], k = s / lens[i]
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
  }
  const forks = Array.from({ length: Math.floor(random() * 3) + (bold ? 1 : 0) }, () => [0.12 + random() * 0.76, random() < 0.5 ? -1 : 1, reach * (0.5 + 0.5 * random())])
  const frames = [0, 1, 2].map(() => {
    const pts: Point[] = [line[0]]
    let sign = random() < 0.5 ? -1 : 1
    line.slice(1).forEach((b, i) => {
      const a = line[i], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1
      const n = Math.max(1, Math.round(len / (10 + random() * 16)))
      for (let j = 1; j < n; j++) {
        const t = (j + (random() - 0.5) * 0.6) / n, o = amp * (0.3 + 0.7 * random()) * (random() < 0.8 ? (sign = -sign) : sign)
        pts.push(inBox([a[0] + dx * t - dy / len * o, a[1] + dy * t + dx / len * o]))
      }
      pts.push(b)
    })
    let d = path(pts)
    for (const [t, side, r] of forks) {
      // Mostly across the cut (the cut runs mostly top to bottom); every fork point stays within r of its root.
      const p = pts[Math.round(t * (pts.length - 1))], m = (random() - 0.5) * 0.6, k = (random() - 0.5) * 0.2
      d += path([p, inBox([p[0] + side * r * 0.45, p[1] + (m * 0.45 + k) * r]), inBox([p[0] + side * r * 0.8, p[1] + m * r * 0.8])])
    }
    return d
  })
  const sparks = Array.from({ length: bold ? 5 + Math.floor(random() * 4) : 2 + Math.floor(random() * 3) }, () => {
    const [x, y] = at(random()), a = Math.PI + (random() - 0.5) * 1.6, ux = Math.cos(a), uy = Math.sin(a)
    let len = 3 + random() * 4, travel = 8 + random() * 10
    const room = Math.min(ux < 0 ? x / -ux : (bw - x) / ux, uy < 0 ? y / -uy : uy > 0 ? (h - y) / uy : Infinity)
    const f = Math.min(1, room / (len + travel))
    len *= f; travel *= f
    return { d: path([[x, y], [x + ux * len, y + uy * len]]), sx: round(ux * travel), sy: round(uy * travel), delay: round(random() * 0.45 * 100) / 100 }
  })
  return { box: [round(bw), h], amp, reach, frames, sparks, flick: Math.round(bold ? 45 + random() * 45 : 70 + random() * 50) }
}

export function mountVolt(hero: HTMLElement, current: () => HTMLElement, signal: AbortSignal) {
  const layer = hero.querySelector<HTMLElement>("[data-volt-layer]")
  if (!layer || !hero.dataset.volt) return { charge: () => {}, place: () => {}, cut: () => {} }
  const row = layer.parentElement!
  const svg = layer.querySelector("svg")!
  const [glow, core, fork] = Array.from(svg.querySelectorAll("path"))
  const edge = hero.querySelector<HTMLElement>("[data-volt-edge]")
  const bold = () => hero.dataset.volt === "bold"
  // Clamp to the visible part of a scrolling dot strip, in the row's own pixels.
  const centre = (dot: HTMLElement) => {
    const r = row.getBoundingClientRect(), d = dot.getBoundingClientRect(), s = dot.parentElement!.getBoundingClientRect()
    return Math.min(s.right, Math.max(s.left, d.left + d.width / 2)) - r.left
  }
  const place = () => layer.style.setProperty("--volt-x", `${centre(current())}px`)
  const restart = (element: Element, name: string) => {
    element.removeAttribute(name)
    void (element as HTMLElement).offsetWidth
    element.setAttribute(name, "")
  }
  const charge = (from: HTMLElement, slide: HTMLElement) => {
    const a = centre(from)
    place()
    if (document.hidden) return
    const random = fire(), strong = bold(), b = centre(current()), width = row.offsetWidth
    svg.setAttribute("viewBox", `0 0 ${width} 44`)
    svg.setAttribute("width", String(width))
    const arc = voltArc(a, b, VOLT_MID, strong ? 9 : 6, random)
    glow.setAttribute("d", arc)
    core.setAttribute("d", arc)
    fork.setAttribute("d", voltForks(a, b, VOLT_MID, strong ? 14 : 9, random))
    layer.querySelector(".rf-volt-halo path")?.setAttribute("d", voltHalo(random))
    slide.querySelector(".rf-volt-rays path")?.setAttribute("d", voltRays(random))
    // Flicker timing and the spark's tilt change on every fire, within the stylesheet's bounds (0.85 to 1.15).
    hero.style.setProperty("--volt-k", String(round(0.85 + random() * 0.3)))
    hero.style.setProperty("--volt-tilt", `${Math.round(-30 + random() * 20)}deg`)
    restart(layer, "data-volt-run")
    hero.querySelectorAll("[data-volt-arrive]").forEach((other) => other.removeAttribute("data-volt-arrive"))
    restart(slide, "data-volt-arrive")
  }
  /** Draws a fresh cut-edge arc for a slide change over an art box of w x h pixels. */
  const cut = (w: number, h: number) => {
    if (!edge || document.hidden) return
    const points = (edge.dataset.voltEdge ?? "").split(" ").map((pair) => pair.split(",").map(Number))
    const arc = cutArc(points, w, h, bold(), fire())
    const art = edge.querySelector("svg")!
    art.setAttribute("viewBox", `0 0 ${arc.box.join(" ")}`)
    art.querySelectorAll(".rf-cut-frame").forEach((frame, i) => frame.querySelectorAll("path").forEach((line) => line.setAttribute("d", arc.frames[i])))
    art.querySelectorAll<SVGPathElement>(".rf-cut-spark").forEach((spark, i) => {
      const s = arc.sparks[i]
      spark.setAttribute("d", s ? s.d : "")
      if (s) spark.setAttribute("style", `--sx:${s.sx}px;--sy:${s.sy}px;--sd:${s.delay}`)
    })
    edge.style.setProperty("--cut-flick", `${arc.flick}ms`)
  }
  current().parentElement?.addEventListener("scroll", place, { signal, passive: true })
  place()
  return { charge, place, cut }
}
