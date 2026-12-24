import sharp from "sharp"

// Share image for a product with a cut-out photo: the cut-out flattened onto the light surface (white canvas),
// 1200 x 630 JPEG. A small cut-out is never enlarged. Server only (route handler).

export const OG_WIDTH = 1200
export const OG_HEIGHT = 630
const SURFACE = { r: 255, g: 255, b: 255 }
const SUBJECT_BOX = { width: 1000, height: 520 }

export async function flattenOgImage(cutoutPng: Buffer): Promise<Buffer> {
  const subject = await sharp(cutoutPng)
    .resize({ ...SUBJECT_BOX, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer()
  return sharp({ create: { width: OG_WIDTH, height: OG_HEIGHT, channels: 3, background: SURFACE } })
    .composite([{ input: subject, gravity: "centre" }])
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer()
}
