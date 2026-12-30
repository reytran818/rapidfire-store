import sharp from "sharp"
import { optimizeUpload, UPLOAD_WIDTH, type UploadedFile } from "../optimize"
import { optimizeUploadedPhotos } from "../routes"
import { clearSnapshot, setSnapshot } from "../../shop-settings/snapshot"
import { WARM_WIDTHS, warmPhotos, warmUrls } from "../warm"

const file = (buffer: Buffer, originalname: string, mimetype: string): UploadedFile => ({ buffer, originalname, mimetype, size: buffer.length })
const picture = (width: number, height: number, alpha = false) =>
  sharp({ create: { width, height, channels: alpha ? 4 : 3, background: alpha ? { r: 200, g: 20, b: 120, alpha: 0 } : "#c81478" } })

describe("a file that says it is a picture", () => {
  it.each([
    ["x.jpg", "image/jpeg"], ["x.jpg", "text/plain"], ["notes.txt", "image/png"], ["X.PNG", "application/octet-stream"], ["a.webp", "image/webp"], ["a.gif", "image/gif"],
  ])("is refused with a plain sentence when its bytes are text: %s (%s)", async (name, type) => {
    await expect(optimizeUpload(file(Buffer.from("this is plain text, not a picture"), name, type))).rejects.toThrow(
      `${name} is not a picture we can read, even though its name or type says it is. Upload a JPEG, PNG or WEBP photo instead.`
    )
  })
  it("text that happens to start with BM is still no picture", async () => {
    await expect(optimizeUpload(file(Buffer.from("BMW parts list, all of them in one text file"), "a.bmp", "image/bmp"))).rejects.toThrow("is not a picture we can read")
    const forged = Buffer.concat([Buffer.from("BMxxxx"), Buffer.alloc(40)])
    await expect(optimizeUpload(file(forged, "x.jpg", "image/jpeg"))).rejects.toThrow("is not a picture we can read")
  })
  it("is refused by the route even with the original-keeping header or the web-ready switch off", async () => {
    const bad = file(Buffer.from("not a picture"), "x.jpg", "image/jpeg")
    for (const headers of [{}, { "x-keep-original": "1" }]) {
      const next = jest.fn()
      await optimizeUploadedPhotos({ files: [bad], headers } as never, {} as never, next)
      expect(next.mock.calls[0][0]?.message).toContain("is not a picture we can read")
    }
  })
  it("leaves a real GIF, a PDF, a CSV and an SVG alone", async () => {
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).gif().toBuffer()
    const bmp = Buffer.concat([Buffer.from("BM"), Buffer.from([58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0]), Buffer.alloc(40)])
    for (const f of [file(gif, "a.gif", "image/gif"), file(bmp, "a.bmp", "image/bmp"), file(Buffer.from("%PDF-1.7 x"), "a.pdf", "application/pdf"), file(Buffer.from("a,b"), "a.csv", "text/csv"), file(Buffer.from("<svg/>"), "a.svg", "image/svg+xml")])
      expect(await optimizeUpload(f)).toBe(f)
  })
})

describe("optimizeUpload", () => {
  it("turns a phone photo upright, drops its location and shrinks it", async () => {
    const raw = await picture(4000, 3000)
      .withExif({ IFD0: { Make: "Example" }, IFD3: { GPSLatitude: "51/1 30/1 0/1", GPSLatitudeRef: "N" } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect((await sharp(raw).metadata()).orientation).toBe(6)
    const out = await optimizeUpload(file(raw, "IMG 0001.JPG", "image/jpeg"))
    const meta = await sharp(out.buffer).metadata()
    expect(out).toMatchObject({ originalname: "IMG 0001.webp", mimetype: "image/webp", size: out.buffer.length })
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", UPLOAD_WIDTH, 3413])
    expect([meta.exif, meta.xmp, meta.iptc]).toEqual([undefined, undefined, undefined])
  })
  it("keeps the transparent background of a cut-out and never enlarges", async () => {
    const out = await optimizeUpload(file(await picture(300, 200, true).png().toBuffer(), "cut.out.png", "image/png"))
    const meta = await sharp(out.buffer).metadata()
    expect(out.originalname).toBe("cut.out.webp")
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([300, 200, true])
    expect((await sharp(out.buffer).ensureAlpha().raw().toBuffer())[3]).toBe(0)
  })
  it("leaves a small clean WEBP, a PDF, a CSV, an SVG and a moving picture alone", async () => {
    const noise = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).webp({ quality: 60 }).toBuffer()
    const moving = await sharp(Buffer.concat([Buffer.alloc(300, 10), Buffer.alloc(300, 240)]), { raw: { width: 10, height: 20, channels: 3, pageHeight: 10 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer()
    expect((await sharp(moving).metadata()).pages).toBe(2)
    for (const f of [
      file(noise, "a.webp", "image/webp"), file(moving, "m.webp", "image/webp"),
      file(Buffer.from("%PDF-1.7 example"), "coa.pdf", "application/pdf"), file(Buffer.from("sku,price\na,1"), "p.csv", "text/csv"),
      file(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "l.svg", "image/svg+xml"),
    ]) expect(await optimizeUpload(f)).toBe(f)
  })
  it("keeps a tall label readable and an animated PNG moving", async () => {
    const tall = await optimizeUpload(file(await picture(1200, 9000).png().toBuffer(), "label.png", "image/png"))
    const meta = await sharp(tall.buffer).metadata()
    expect([meta.width, meta.height]).toEqual([1200, 9000])
    const png = await picture(10, 10).png().toBuffer()
    const at = png.indexOf("IDAT") - 4
    const apng = file(Buffer.concat([png.subarray(0, at), Buffer.from([0, 0, 0, 8]), Buffer.from("acTL"), Buffer.alloc(12), png.subarray(at)]), "a.png", "image/png")
    expect(await optimizeUpload(apng)).toBe(apng)
  })
  it("takes a JPEG without its end mark and an AVIF with a general name, and says when a photo has too many pixels", async () => {
    const jpeg = await picture(500, 400).jpeg().toBuffer()
    const unended = await optimizeUpload(file(jpeg.subarray(0, -2), "scan.jpg", "image/jpeg"))
    expect([unended.mimetype, (await sharp(unended.buffer).metadata()).width]).toEqual(["image/webp", 500])
    // A phone's motion photo: a trailer after the end mark, and stray bytes every decoder forgives.
    const table = jpeg.indexOf(Buffer.from([0xff, 0xc0]))
    const motion = Buffer.concat([jpeg.subarray(0, table), Buffer.from([1, 2, 3]), jpeg.subarray(table), Buffer.alloc(5000, 7)])
    expect((await optimizeUpload(file(motion, "motion.jpg", "image/jpeg"))).mimetype).toBe("image/webp")
    const avif = await picture(64, 64).avif().toBuffer()
    avif.write("mif1", 8, "latin1")
    const kept = file(avif, "a.avif", "image/avif")
    expect(await optimizeUpload(kept)).toBe(kept)
    const huge = Buffer.from(jpeg)
    const frame = huge.indexOf(Buffer.from([0xff, 0xc0]))
    huge.writeUInt16BE(9000, frame + 5)
    huge.writeUInt16BE(12000, frame + 7)
    await expect(optimizeUpload(file(huge, "big.jpg", "image/jpeg"))).rejects.toThrow("too many pixels")
  })
  it("goes on with the next photo after a refused one", async () => {
    const cut = (await picture(500, 500).jpeg().toBuffer()).subarray(0, 300)
    const [bad, good] = await Promise.allSettled([optimizeUpload(file(cut, "b.jpg", "image/jpeg")), optimizeUpload(file(await picture(20, 20).jpeg().toBuffer(), "c.jpg", "image/jpeg"))])
    expect([bad.status, good.status]).toEqual(["rejected", "fulfilled"])
  })
  it("refuses a HEIC and a damaged photo with words staff can act on", async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(20)])
    await expect(optimizeUpload(file(heic, "a.heic", "image/heic"))).rejects.toThrow(/Save it as JPEG/)
    const cut = (await picture(500, 500).jpeg().toBuffer()).subarray(0, 300)
    await expect(optimizeUpload(file(cut, "b.jpg", "image/jpeg"))).rejects.toThrow(/could not be read/)
  })
})

describe("the upload route", () => {
  const run = async (headers: Record<string, string>) => {
    const jpeg = file(await picture(50, 50).jpeg().toBuffer(), "a.jpg", "image/jpeg")
    const req = { headers, files: [jpeg] } as any
    const res = { statusCode: 200, json: jest.fn() } as any
    const next = jest.fn()
    await optimizeUploadedPhotos(req, res, next)
    return { req, next, jpeg }
  }
  it("replaces the photo before Medusa stores it", async () => {
    const { req, next } = await run({})
    expect(req.files[0].mimetype).toBe("image/webp")
    expect(next).toHaveBeenCalledWith()
  })
  it("keeps a lab certificate exactly as uploaded", async () => {
    const { req, jpeg } = await run({ "x-keep-original": "1" })
    expect(req.files[0]).toBe(jpeg)
  })
  it("stores photos exactly as uploaded while staff have the web-ready switch off in Shop settings, and again after it is on", async () => {
    setSnapshot([{ key: "photos.web_ready", value: false, previous: null, version: 1, changed_at: new Date().toISOString(), updated_by: null }])
    try {
      const off = await run({})
      expect(off.req.files[0]).toBe(off.jpeg)
      expect(off.next).toHaveBeenCalledWith()
    } finally {
      clearSnapshot()
    }
    expect((await run({})).req.files[0].mimetype).toBe("image/webp")
  })
})

describe("preparing the sizes", () => {
  const photo = "https://api.example.com/static/1-a b.webp"
  it("asks the shop's own optimiser, and only over https", () => {
    const urls = warmUrls(photo, "https://shop.example.com/us")
    expect(urls).toHaveLength(WARM_WIDTHS.length)
    expect(urls[0]).toBe(`https://shop.example.com/_next/image?url=${encodeURIComponent(photo)}&w=256&q=75`)
    expect([warmUrls(photo, undefined), warmUrls(photo, "http://localhost:9101"), warmUrls("x", "https://shop.example.com")]).toEqual([[], [], []])
  })
  it("goes on after a failure and never rejects", async () => {
    const get = jest.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(0) })
    await expect(warmPhotos([photo], "https://shop.example.com", get as any)).resolves.toBeUndefined()
    expect(get).toHaveBeenCalledTimes(WARM_WIDTHS.length)
  })
})
