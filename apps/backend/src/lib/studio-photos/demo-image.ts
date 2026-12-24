import { createHash } from "node:crypto"
import sharp from "sharp"

// The demo image store recipe. It must stay byte for byte equal to copyPhoto in the demo
// branch's tools/demo-site/export.mjs and to tools/studio-photos/demo-image.mjs: the demo store
// names every photo by the SHA-256 of these output bytes (/demo-api/images/<sha>.webp). Both
// copies pin the same golden digest in their tests, so a drift fails one of them.
export async function demoImage(bytes: Buffer): Promise<{ data: Buffer; sha: string; name: string }> {
  const resized = sharp(bytes, { limitInputPixels: 50000000 })
    .rotate()
    .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
  let data = await resized.clone().webp({ quality: 80, effort: 5 }).toBuffer()
  for (const quality of [70, 60, 50]) {
    if (data.length <= 150000) break
    data = await resized.clone().webp({ quality, effort: 5 }).toBuffer()
  }
  const sha = createHash("sha256").update(data).digest("hex")
  return { data, sha, name: `${sha}.webp` }
}

/** A deterministic 64x48 gradient with alpha, used by both recipe copies' golden tests. */
export function goldenImageInput(): { pixels: Buffer; width: number; height: number } {
  const width = 64
  const height = 48
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      pixels[i] = (x * 4) % 256
      pixels[i + 1] = (y * 5) % 256
      pixels[i + 2] = (x * y) % 256
      pixels[i + 3] = x < 4 || y < 4 || x >= width - 4 || y >= height - 4 ? 0 : 255
    }
  }
  return { pixels, width, height }
}
