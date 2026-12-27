/** @jest-environment jsdom */
import { cutArc, voltArc, voltForks, voltHalo, voltRays, voltRandom, VOLT_MID } from "../hero-volt"

// The leading half of the shared sticker bolt, as home-hero.tsx derives it (viewBox units, 24 x 20 from y = 2).
const EDGE = [[13.5, 2], [5, 13.2], [10.6, 13.2], [9.6, 22]]
// Art boxes the cut runs over: phone portrait, tablet, desktop full-bleed 16:9.
const BOXES: [number, number][] = [[375, 562], [768, 432], [1440, 810], [1920, 1080], [2560, 1440]]
const points = (d: string) => Array.from(d.matchAll(/[ML]\s*(-?[\d.]+)\s+(-?[\d.]+)/g)).map((m) => [Number(m[1]), Number(m[2])])
const seeds = Array.from({ length: 1000 }, (_, i) => (i * 2654435761) >>> 0)

// Distance from p to the polyline of the edge mapped to the arc box.
const toBox = (w: number, h: number) => EDGE.map(([x, y]) => [x / 24 * w * 0.2, (y - 2) / 20 * h])
const distance = (p: number[], line: number[][]) => Math.min(...line.slice(1).map((b, i) => {
  const a = line[i], dx = b[0] - a[0], dy = b[1] - a[1]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}))

describe("cut-edge arc stays on the cut, inside its box", () => {
  it.each(BOXES)("1,000 fires at %p x %p, subtle and bold", (w, h) => {
    const line = toBox(w, h), bw = w * 0.2, bad: string[] = []
    const check = (ok: boolean, what: string) => { if (!ok && bad.length < 5) bad.push(what) }
    const inside = ([x, y]: number[], slack = 0.1) => x >= -slack && x <= bw + slack && y >= -slack && y <= h + slack
    const corner = (n: number) => Math.round(n * 10) / 10
    for (const bold of [false, true]) {
      for (const seed of seeds) {
        const arc = cutArc(EDGE, w, h, bold, voltRandom(seed))
        check(arc.frames.length === 3, "three frames")
        check(arc.box[0] === corner(bw) && arc.box[1] === h, "box")
        for (const frame of arc.frames) {
          const [main, ...forks] = frame.split(/(?=M)/)
          const pts = points(main)
          // Exact vertices of the clip polygon: the arc starts and ends on the cut.
          check(pts[0][0] === corner(line[0][0]) && pts[0][1] === corner(line[0][1]), `start ${seed}`)
          check(pts[pts.length - 1][0] === corner(line[3][0]) && pts[pts.length - 1][1] === corner(line[3][1]), `end ${seed}`)
          for (const corn of line) check(pts.some(([x, y]) => x === corner(corn[0]) && y === corner(corn[1])), `corner ${seed}`)
          for (const p of pts) check(distance(p, line) <= arc.amp + 0.2 && inside(p), `point ${seed} ${p}`)
          check(forks.length <= 3, "forks")
          for (const fork of forks) for (const p of points(fork)) check(distance(p, line) <= arc.amp + arc.reach + 0.2 && inside(p), `fork ${seed} ${p}`)
        }
        check(arc.sparks.length >= (bold ? 5 : 2) && arc.sparks.length <= (bold ? 8 : 4), "spark count")
        for (const spark of arc.sparks) {
          // Every spark, wherever its travel ends, stays inside the box, and starts early enough to die before landing.
          for (const [x, y] of points(spark.d)) check(inside([x, y], 0.2) && inside([x + spark.sx, y + spark.sy], 0.2), `spark ${seed}`)
          check(spark.delay >= 0 && spark.delay <= 0.45, "spark delay")
        }
        check(arc.flick >= 45 && arc.flick <= 120, "flick")
      }
    }
    expect(bad).toEqual([])
  })

  it("bold is thicker and throws more sparks than subtle", () => {
    const subtle = seeds.slice(0, 200).map((s) => cutArc(EDGE, 1440, 810, false, voltRandom(s)))
    const bold = seeds.slice(0, 200).map((s) => cutArc(EDGE, 1440, 810, true, voltRandom(s)))
    const sum = (list: { sparks: unknown[] }[]) => list.reduce((n, a) => n + a.sparks.length, 0)
    expect(sum(bold)).toBeGreaterThan(sum(subtle))
    expect(bold[0].amp).toBeGreaterThan(subtle[0].amp)
  })
})

describe("randomness", () => {
  it("is deterministic for a fixed seed", () => {
    expect(cutArc(EDGE, 768, 432, true, voltRandom(42))).toEqual(cutArc(EDGE, 768, 432, true, voltRandom(42)))
    expect(voltArc(22, 154, VOLT_MID, 9, voltRandom(7))).toBe(voltArc(22, 154, VOLT_MID, 9, voltRandom(7)))
    expect(voltHalo(voltRandom(3))).toBe(voltHalo(voltRandom(3)))
  })

  it("never repeats between consecutive fires", () => {
    for (let i = 0; i < seeds.length - 1; i++) {
      const a = cutArc(EDGE, 375, 562, false, voltRandom(seeds[i])), b = cutArc(EDGE, 375, 562, false, voltRandom(seeds[i + 1]))
      expect(a.frames[0]).not.toBe(b.frames[0])
      expect(voltArc(22, 154, VOLT_MID, 6, voltRandom(seeds[i]))).not.toBe(voltArc(22, 154, VOLT_MID, 6, voltRandom(seeds[i + 1])))
    }
  })

  it("varies the point count, fork count and spark count across fires", () => {
    const counts = new Set(seeds.slice(0, 200).map((s) => points(cutArc(EDGE, 1440, 810, false, voltRandom(s)).frames[0].split(/(?=M)/)[0]).length))
    const forks = new Set(seeds.slice(0, 200).map((s) => cutArc(EDGE, 1440, 810, false, voltRandom(s)).frames[0].split(/(?=M)/).length - 1))
    const dotPoints = new Set(seeds.slice(0, 200).map((s) => points(voltArc(22, 330, VOLT_MID, 6, voltRandom(s))).length))
    expect(counts.size).toBeGreaterThan(3)
    expect(Array.from(forks).sort()).toEqual([0, 1, 2])
    expect(dotPoints.size).toBeGreaterThan(3)
  })
})

describe("dot arc, halo and slide action rays stay in their own boxes", () => {
  it("dot forks: 0 to 3, inside the 44 px row and between the ends", () => {
    const seen = new Set<number>()
    for (const seed of seeds) {
      const random = voltRandom(seed)
      const d = voltForks(22, 330, VOLT_MID, 14, random)
      const parts = d ? d.split(/(?=M)/) : []
      seen.add(parts.length)
      expect(parts.length).toBeLessThanOrEqual(3)
      for (const [x, y] of points(d)) {
        expect(x).toBeGreaterThanOrEqual(22 - 14)
        expect(x).toBeLessThanOrEqual(330 + 14)
        expect(y).toBeGreaterThanOrEqual(VOLT_MID - 14)
        expect(y).toBeLessThanOrEqual(VOLT_MID + 14)
      }
    }
    expect(Array.from(seen).sort()).toEqual([0, 1, 2, 3])
  })

  it("halo crackle stays inside its 32 x 38 box and rays inside 12 x 16", () => {
    for (const seed of seeds) {
      for (const [x, y] of points(voltHalo(voltRandom(seed)))) {
        expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(32)
        expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(38)
      }
      for (const [x, y] of points(voltRays(voltRandom(seed)))) {
        expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(12)
        expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(16)
      }
    }
  })
})
