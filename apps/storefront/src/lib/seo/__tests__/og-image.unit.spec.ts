import sharp from "sharp"
import { flattenOgImage, OG_HEIGHT, OG_WIDTH } from "../og-image"

// A small transparent cut-out with a solid dark square in the middle.
const cutout = async (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 20, g: 20, b: 20, alpha: 1 } } }).png().toBuffer(), gravity: "centre" }])
    .png()
    .toBuffer()

describe("flattenOgImage", () => {
  it("returns a 1200 x 630 JPEG", async () => {
    const out = await flattenOgImage(await cutout(300, 300))
    const meta = await sharp(out).metadata()
    expect(meta.format).toBe("jpeg")
    expect([meta.width, meta.height]).toEqual([OG_WIDTH, OG_HEIGHT])
  })

  it("flattens transparent pixels onto the light surface (white), not black", async () => {
    const out = await flattenOgImage(await cutout(300, 300))
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true })
    const corner = (0 * info.width + 0) * info.channels
    expect(data[corner]).toBeGreaterThan(240)
    expect(data[corner + 1]).toBeGreaterThan(240)
    expect(data[corner + 2]).toBeGreaterThan(240)
  })

  it("does not enlarge a small cut-out past its own size", async () => {
    const out = await flattenOgImage(await cutout(40, 40))
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true })
    // Centre of the canvas is dark (the subject); a point well away from it stays white.
    const centre = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels
    const far = (10 * info.width + 10) * info.channels
    expect(data[centre]).toBeLessThan(100)
    expect(data[far]).toBeGreaterThan(240)
  })
})
