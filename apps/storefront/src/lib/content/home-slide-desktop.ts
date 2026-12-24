/**
 * Desktop home slides (64rem and wider, owner direction 2026-12-04): the picture runs edge to edge and the copy sits on
 * the picture's own empty area. Everything here is in fractions of the delivered desktop file, derived from the real
 * pack boxes, so the CSS can place the copy zone and the vertical crop without guessing.
 *
 * The frame is full width, so the picture is never cropped sideways; only empty sky or rock above and below can be cut
 * when the first screen is shorter than the 16:9 picture. The bottom DESKTOP_BAND_PX of the frame carries the controls
 * row and must be clear of every pack.
 */
export type Box = { left: number; top: number; right: number; bottom: number }
export type DesktopSide = "start" | "end" | "top"
export type DesktopPlan = { side: DesktopSide; packs: Box[]; zone: Box; posY: number }

export const DESKTOP_BAND_PX = 80
/** The frame never shows less than this share of the picture height (very wide, short windows). */
export const MIN_VISIBLE = 0.8
/** Breathing room between the copy zone and the nearest pack, as a fraction of the file. */
const GAP = 0.012
/** Share of the picture height the controls band needs at the smallest desktop picture (80 of 576 px). */
const BAND_SHARE = 0.14

export const intersects = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

export function desktopPlan(packs: Box[], side: DesktopSide): DesktopPlan {
  if (!packs.length) throw new Error("desktop plan needs the pack boxes")
  const left = Math.min(...packs.map((p) => p.left)), right = Math.max(...packs.map((p) => p.right))
  let zone: Box
  if (side === "start") zone = { left: 0, top: 0, right: left - GAP, bottom: 1 }
  else if (side === "end") zone = { left: right + GAP, top: 0, right: 1, bottom: 1 }
  else {
    // Above the products: left of the tallest pack, and above every pack that starts left of it.
    const tallest = packs.reduce((a, b) => (b.top < a.top ? b : a))
    const below = packs.filter((p) => p.left < tallest.left)
    zone = { left: 0, top: 0, right: tallest.left - GAP, bottom: Math.min(...below.map((p) => p.top)) - GAP }
  }
  if (zone.right - zone.left < 0.15 || zone.bottom - zone.top < 0.3) throw new Error(`no room for the copy on the ${side} side`)
  // Balance the vertical crop between the free sky above the packs and the free ground below them (less the band).
  const top = Math.min(...packs.map((p) => p.top)), bottom = Math.max(...packs.map((p) => p.bottom))
  const below = Math.max(0.001, 1 - bottom - BAND_SHARE)
  const posY = Math.round(Math.min(1, Math.max(0, top / (top + below))) * 1000) / 1000
  return { side, packs, zone, posY }
}

/** The geometry the CSS produces for a frame `width` px wide whose first screen is `cap` px tall. */
export function framePlacement(plan: DesktopPlan, width: number, cap: number) {
  const pictureWidth = width, pictureHeight = width * 9 / 16
  const height = Math.max(Math.min(pictureHeight, cap), pictureHeight * MIN_VISIBLE)
  const crop = (pictureHeight - height) * plan.posY
  const map = (b: Box): Box => ({ left: b.left * width, right: b.right * width, top: b.top * pictureHeight - crop, bottom: b.bottom * pictureHeight - crop })
  const z = map(plan.zone)
  return {
    pictureWidth, pictureHeight, height, crop,
    packs: plan.packs.map(map),
    zone: { ...z, top: Math.max(0, z.top), bottom: Math.min(height - DESKTOP_BAND_PX, z.bottom) },
  }
}

/** CSS custom properties for one slide: zone edges and the vertical crop anchor. */
export function desktopStyle(plan: DesktopPlan): Record<string, string> {
  const f = (n: number) => String(Math.round(n * 10000) / 10000)
  return {
    "--hero-zl": f(plan.zone.left), "--hero-zr": f(plan.zone.right),
    "--hero-zt": f(plan.zone.top), "--hero-zb": f(plan.zone.bottom),
    "--hero-py": f(plan.posY),
  }
}

/**
 * Brand logo size on desktop, by area so wide wordmarks and tall marks look equally heavy. CSS pixels, so enlarged
 * text never blows the file past its sharp size; phones show 75 %. Null when the file cannot stay sharp at 2x.
 */
const LOGO_AREA = 64 * 128
export function logoDisplay(file: { width: number; height: number }): { width: number; height: number } | null {
  const aspect = file.width / file.height
  let height = Math.min(88, Math.max(32, Math.sqrt(LOGO_AREA / aspect)))
  let width = height * aspect
  if (width > 260) { width = 260; height = width / aspect }
  width = Math.round(width); height = Math.round(height)
  return width * 2 <= file.width && height * 2 <= file.height ? { width, height } : null
}
