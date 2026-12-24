import {
  DESKTOP_BAND_PX,
  desktopPlan,
  framePlacement,
  intersects,
  logoDisplay,
  type Box,
} from "@lib/content/home-slide-desktop"

// Real pack boxes from the re-plate receipts (desktop files, own pixels), as fractions of the file.
const fr = (w: number, h: number, b: { left: number; top: number; width: number; height: number }): Box =>
  ({ left: b.left / w, top: b.top / h, right: (b.left + b.width) / w, bottom: (b.top + b.height) / h })

const HOUSE = [
  { left: 207, top: 378, width: 334, height: 305 },
  { left: 594, top: 389, width: 377, height: 293 },
  { left: 1039, top: 251, width: 352, height: 430 },
].map((b) => fr(1600, 900, b))
const DEVOUR = [fr(1440, 810, { left: 374, top: 172, width: 666, height: 369 })]
const JEETER = [fr(1440, 810, { left: 605, top: 110, width: 226, height: 422 })]
const DEALS = [
  { left: 276, top: 301, width: 389, height: 310 },
  { left: 762, top: 185, width: 378, height: 423 },
].map((b) => fr(1440, 810, b))

// Desktop viewports the proof covers, with the first-screen cap the hero gets (viewport minus the header and strip).
const SIZES: [number, number][] = [[1024, 644], [1280, 676], [1440, 776], [1920, 956], [2560, 1316], [2560, 900], [1366, 600]]

describe("desktop slide plan: the copy zone never touches a product", () => {
  it.each([
    ["start", DEVOUR], ["start", JEETER], ["end", DEALS], ["top", HOUSE],
  ] as const)("a %s zone is clear of every pack", (side, packs) => {
    const plan = desktopPlan(packs, side)
    for (const pack of packs) expect(intersects(plan.zone, pack)).toBe(false)
    expect(plan.zone.right - plan.zone.left).toBeGreaterThan(0.15)
    expect(plan.zone.bottom - plan.zone.top).toBeGreaterThan(0.3)
  })

  it("a top zone ends above the highest pack it spans and left of the tallest pack", () => {
    const zone = desktopPlan(HOUSE, "top").zone
    expect(zone.right).toBeLessThan(1039 / 1600)
    expect(zone.bottom).toBeLessThan(378 / 900)
    expect(zone.top).toBe(0)
  })

  it("refuses a side with no room, instead of placing copy over a product", () => {
    expect(() => desktopPlan(HOUSE, "start")).toThrow(/no room/)
  })
})

describe("desktop frame placement: whole products, a pack-free controls band", () => {
  it.each(SIZES)("every pack stays whole and above the controls band at %i x %i", (width, cap) => {
    for (const [packs, side] of [[HOUSE, "top"], [DEVOUR, "start"], [JEETER, "start"], [DEALS, "end"]] as const) {
      const plan = desktopPlan(packs, side)
      const f = framePlacement(plan, width, cap)
      expect(f.height).toBeLessThanOrEqual(f.pictureHeight + 0.01)
      for (const p of f.packs) {
        expect(p.top).toBeGreaterThanOrEqual(0)
        expect(p.bottom).toBeLessThanOrEqual(f.height - DESKTOP_BAND_PX)
      }
      // The zone in frame pixels stays inside the frame and above the band.
      expect(f.zone.top).toBeGreaterThanOrEqual(0)
      expect(f.zone.bottom).toBeLessThanOrEqual(f.height - DESKTOP_BAND_PX)
    }
  })

  it("is full bleed: the picture spans the whole width and never crops sideways", () => {
    const f = framePlacement(desktopPlan(DEVOUR, "start"), 1440, 776)
    expect(f.pictureWidth).toBe(1440)
    expect(f.pictureHeight).toBe(810)
  })
})

describe("brand logo display size", () => {
  it("sizes by area so a wordmark and a tall mark balance, within height limits", () => {
    const wide = logoDisplay({ width: 600, height: 92 })!
    const tall = logoDisplay({ width: 300, height: 300 })!
    expect(wide.height).toBeLessThan(tall.height)
    expect(wide.width).toBeGreaterThan(tall.width)
    expect(tall.height).toBeLessThanOrEqual(88)
  })

  it("keeps the name when the file is too small to stay sharp at 2x", () => {
    expect(logoDisplay({ width: 143, height: 100 })).toBeNull()
    const stiiizy = logoDisplay({ width: 587, height: 300 })!
    expect(stiiizy.height * 2).toBeLessThanOrEqual(300)
    expect(stiiizy.width * 2).toBeLessThanOrEqual(587)
  })
})
