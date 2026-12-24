import sharp from "sharp"
import {
  API_LONG_EDGE,
  checkPhoto,
  colourDistance,
  hammingDistance,
  looksAlike,
  MAX_PHOTO_BYTES,
  PhotoProcessingError,
  renderPhoto,
  sniffPhotoType,
  visualSignature,
} from "../images"

// Real sharp on generated images (no files from disk, no people).

async function photo(width: number, height: number, colour = { r: 200, g: 40, b: 120 }, options: { orientation?: number } = {}) {
  let img = sharp({ create: { width, height, channels: 3, background: colour } }).jpeg({ quality: 90 })
  if (options.orientation) {
    img = img.withMetadata({ orientation: options.orientation })
  }
  return img.toBuffer()
}

function heicHeader(): Buffer {
  const buf = Buffer.alloc(64)
  buf.writeUInt32BE(24, 0)
  buf.write("ftypheic", 4, "latin1")
  return buf
}

describe("photo intake", () => {
  it("sniffs the type from the bytes, not the name", async () => {
    expect(sniffPhotoType(await photo(10, 10))).toBe("image/jpeg")
    expect(sniffPhotoType(await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).png().toBuffer())).toBe("image/png")
    expect(sniffPhotoType(await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).webp().toBuffer())).toBe("image/webp")
    expect(sniffPhotoType(heicHeader())).toBe("image/heic")
    expect(sniffPhotoType(Buffer.from("%PDF-1.7"))).toBeNull()
  })

  it("refuses empty, unknown and over-10 MB files", async () => {
    expect(checkPhoto(Buffer.alloc(0))).toMatchObject({ ok: false, code: "empty_file" })
    expect(checkPhoto(Buffer.from("hello world"))).toMatchObject({ ok: false, code: "unsupported_type" })
    const big = Buffer.concat([await photo(10, 10), Buffer.alloc(MAX_PHOTO_BYTES)])
    expect(checkPhoto(big)).toMatchObject({ ok: false, code: "file_too_large" })
    expect(checkPhoto(await photo(10, 10))).toEqual({ ok: true, media_type: "image/jpeg" })
  })
})

describe("image resize path", () => {
  it("shrinks a large photo to 1568 px on the long edge as JPEG for the model", async () => {
    const out = await renderPhoto(await photo(4000, 3000), { longEdge: API_LONG_EDGE, format: "jpeg" })
    expect(out.media_type).toBe("image/jpeg")
    expect(Math.max(out.width, out.height)).toBe(1568)
    expect(out.height).toBe(1176)
    const meta = await sharp(out.data).metadata()
    expect(meta.format).toBe("jpeg")
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(1568)
  })

  it("never enlarges a small photo", async () => {
    const out = await renderPhoto(await photo(800, 600), { longEdge: API_LONG_EDGE, format: "jpeg" })
    expect([out.width, out.height]).toEqual([800, 600])
  })

  it("applies the EXIF rotation, then strips all metadata (no GPS or camera data kept)", async () => {
    const rotated = await photo(400, 200, undefined, { orientation: 6 })
    expect((await sharp(rotated).metadata()).orientation).toBe(6)
    const out = await renderPhoto(rotated, { longEdge: 2048, format: "webp" })
    expect([out.width, out.height]).toEqual([200, 400])
    const meta = await sharp(out.data).metadata()
    expect(meta.format).toBe("webp")
    expect(meta.exif).toBeUndefined()
    expect(meta.orientation).toBeUndefined()
  })

  it("gives a clear message when a HEIC photo cannot be converted on this server", async () => {
    const failing = (() => {
      throw new Error("heif: Unsupported feature")
    }) as unknown as typeof sharp
    await expect(renderPhoto(heicHeader(), { longEdge: 1568, format: "jpeg" }, failing)).rejects.toMatchObject({
      code: "heic_unsupported",
    })
    await expect(renderPhoto(heicHeader(), { longEdge: 1568, format: "jpeg" })).rejects.toBeInstanceOf(PhotoProcessingError)
  })

  it("converts HEIC when the image library can decode it", async () => {
    const jpeg = await photo(3000, 2000)
    // Stand-in for a sharp build with HEVC support: decode the HEIC as this JPEG.
    const decoding = ((_input: Buffer, options: object) => sharp(jpeg, options)) as unknown as typeof sharp
    const out = await renderPhoto(heicHeader(), { longEdge: 1568, format: "jpeg" }, decoding)
    expect([out.width, out.height]).toEqual([1568, 1045])
  })
})

describe("visual similarity", () => {
  it("is stable for the same image and separates different ones", async () => {
    const left = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#000" } })
      .composite([{ input: await sharp({ create: { width: 32, height: 64, channels: 3, background: "#fff" } }).png().toBuffer(), left: 32, top: 0 }])
      .jpeg()
      .toBuffer()
    const a = await visualSignature(left)
    const b = await visualSignature(left)
    const c = await visualSignature(await photo(64, 64, { r: 10, g: 200, b: 30 }))
    expect(hammingDistance(a.dhash, b.dhash)).toBe(0)
    expect(colourDistance(a.colour, b.colour)).toBe(0)
    expect(looksAlike(a, b)).toBe(true)
    expect(looksAlike(a, c)).toBe(false)
  })
})
