import sharp from "sharp"
import { imageSize } from "next/dist/compiled/image-size"
import { optimizeImage } from "next/dist/server/image-optimizer"

// Exercise the installed optimizer, not an assumed intrinsic size or a mocked Image.
it.each(["image/png", "image/webp", "image/avif"])("preserves a 32px cutout's native dimensions and alpha through %s optimization", async (contentType) => {
  const pixels = Buffer.alloc(32 * 32 * 4)
  for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) pixels.set([10, 220, 50, 255], (y * 32 + x) * 4)
  const source = await sharp(pixels, { raw: { width: 32, height: 32, channels: 4 } }).png().toBuffer()
  const output = await optimizeImage({ buffer: source, contentType, quality: 75, width: 400 })
  if (contentType === "image/avif") {
    // Use Next's metadata reader: the installed libvips can encode AVIF but cannot decode it.
    expect(imageSize(output)).toMatchObject({ width: 32, height: 32 })
    expect(output.includes(Buffer.from("urn:mpeg:mpegB:cicp:systems:auxiliary:alpha"))).toBe(true)
  } else {
    const metadata = await sharp(output).metadata()
    expect(metadata.width).toBe(32)
    expect(metadata.height).toBe(32)
    expect(metadata.hasAlpha).toBe(true)
  }
})
