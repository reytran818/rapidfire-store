import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import {
  parsePhotoOptions,
  photoScriptArgs,
  runPhotoSwitch,
} from "../apply-studio-photos"
import { applyPhotoEntries, samePhotoSnapshot, type PhotoProduct } from "../apply-studio-photos-rules"

it("requires confirmation to write, including revert, and does not need a manifest for revert", () => {
  expect(parsePhotoOptions(["--manifest", "manifest.csv"]).confirm).toBe(false)
  expect(parsePhotoOptions(["--revert"]).confirm).toBe(false)
  expect(parsePhotoOptions(["--revert", "--confirm"]).revert).toBe(true)
  expect(() => parsePhotoOptions([])).toThrow("manifest_required")
  expect(() =>
    parsePhotoOptions(["--manifest", "manifest.csv", "--unknown"]),
  ).toThrow("argument_invalid")
})

// A real CSV and PNG fixture with only the external Medusa modules substituted.
// Catches dry-run writes, lost originals and orphaned uploads after a database failure.
describe("photo switch script", () => {
  let dir: string
  let product: PhotoProduct
  let uploads: { id: string; url: string }[]
  let options: ReturnType<typeof parsePhotoOptions>
  let services: Parameters<typeof runPhotoSwitch>[0]
  let fixtureDigest: string
  const header = "file,source_sha256,products,status,reasons,master_webp_sha256,master_png_sha256\n"
  const row = (file: string, sourceSha: string, status = "auto_ok", reasons = "", handles = "test-product", digest = fixtureDigest) =>
    `${file},${sourceSha},${handles},${status},${reasons},${"b".repeat(64)},${digest}\n`
  beforeEach(async () => {
    const root = path.join(process.cwd(), "node_modules", ".cache", "photo-tests")
    await fs.mkdir(root, { recursive: true })
    dir = await fs.mkdtemp(path.join(root, "fixture-"))
    await fs.mkdir(path.join(dir, "assets", "recipe"), { recursive: true })
    const sha = "a".repeat(64)
    const pixels = Buffer.from(
      [0, 0, 0, 255, 255, 0, 0, 0, 0].flatMap((a) => [50, 60, 70, a]),
    )
    const bytes = await sharp(pixels, { raw: { width: 3, height: 3, channels: 4 } })
      .png({ compressionLevel: 0 }).toBuffer()
    fixtureDigest = createHash("sha256").update(bytes).digest("hex")
    await fs.writeFile(path.join(dir, "assets", "recipe", `${sha}.cutout.png`), bytes)
    await fs.writeFile(path.join(dir, "manifest.csv"), header + row("original.webp", sha, "auto_ok", "", "test-product|second-product"))
    product = {
      id: "prod_one",
      handle: "test-product",
      thumbnail: "https://example.com/original.webp",
      images: [
        {
          id: "img_one",
          url: "https://example.com/original.webp",
          metadata: { alt: "Jar" },
        },
      ],
      metadata: {},
    }
    uploads = []
    options = parsePhotoOptions(["--manifest", path.join(dir, "manifest.csv")])
    services = {
      products: {
        isPublished: async () => true,
        listProducts: async (_, config) =>
          config.skip ? [] : [structuredClone(product)],

      },
      ledger: {
        getState: async () => structuredClone(product.photoState ?? null),
        compareAndSet: async (snapshot, patch) => {
          if (!samePhotoSnapshot(snapshot, product)) return false
          product = { ...product, ...structuredClone(patch) }
          return true
        },
      },
      files: {
        createFiles: async (file) => {
          expect(file.access).toBe("public")
          expect(file.filename.endsWith(".cutout.png")).toBe(true)
          expect(file.filename).not.toContain("a".repeat(64))
          const uploaded = {
            id: "file_one",
            url: "https://example.com/one.cutout.png",
          }
          uploads.push(uploaded)
          return uploaded
        },
        deleteFiles: async (ids) => {
          uploads = uploads.filter((u) => !ids.includes(u.id))
        },
      },
    }
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  async function approvedFixture(approvedHandle = "test-product") {
    product.handle = "test-product"
    const sourceSha = "a".repeat(64)
    const asset = path.join(dir, "assets", "recipe", `${sourceSha}.cutout.png`)
    const bytes = await fs.readFile(asset)
    const digest = createHash("sha256").update(bytes).digest("hex")
    await fs.writeFile(options.manifest!, header + row("original.webp", sourceSha, "auto_ok", "", approvedHandle, digest))
    services.products.isPublished = async () => true
    options.confirm = true
    return { asset, bytes }
  }
  it("refuses a different transparent asset placed at the approved filename", async () => {
    const { asset, bytes } = await approvedFixture()
    await fs.writeFile(asset, await sharp(bytes).tint("red").png().toBuffer())
    expect((await runPhotoSwitch(services, options)).skipped.master_digest_mismatch).toBe(1)
    expect(uploads).toHaveLength(0)
    expect(product.thumbnail).toBe("https://example.com/original.webp")
  })
  it("uploads the exact approved master bytes", async () => {
    const { bytes } = await approvedFixture()
    const create = services.files.createFiles
    services.files.createFiles = async (file) => {
      expect(Buffer.from(file.content, "base64")).toEqual(bytes)
      return create(file)
    }
    expect((await runPhotoSwitch(services, options)).applied).toBe(1)
  })
  it("refuses a legacy manifest without approved master digests on apply", async () => {
    await fs.writeFile(options.manifest!, `file,source_sha256,status,reasons\noriginal.webp,${"a".repeat(64)},auto_ok,\n`)
    await expect(runPhotoSwitch(services, { ...options, confirm: true })).rejects.toThrow("manifest_invalid")
    expect(uploads).toHaveLength(0)
  })
  it("leaves a product outside the approved list on its original despite a matching filename", async () => {
    await approvedFixture("another-product")
    expect((await runPhotoSwitch(services, options)).skipped.product_not_approved).toBe(1)
    expect(uploads).toHaveLength(0)
  })
  it("reports and skips a product unpublished since roster approval", async () => {
    await approvedFixture()
    services.products.isPublished = async () => false
    expect((await runPhotoSwitch(services, options)).skipped.product_not_published).toBe(1)
    expect(uploads).toHaveLength(0)
    expect(product.thumbnail).toBe("https://example.com/original.webp")
  })
  it("discards a new upload if the approved product is unpublished during upload", async () => {
    await approvedFixture()
    let published = true
    services.products.isPublished = async () => published
    const create = services.files.createFiles
    services.files.createFiles = async (file) => {
      const saved = await create(file)
      published = false
      return saved
    }
    expect((await runPhotoSwitch(services, options)).skipped.product_not_published).toBe(1)
    expect(uploads).toHaveLength(0)
    expect(product.thumbnail).toBe("https://example.com/original.webp")
  })
  it("uses the product revision to reject an unpublish after the final publication read", async () => {
    await approvedFixture()
    product.revision = "1"
    let reads = 0
    services.products.isPublished = async () => {
      reads++
      if (reads === 2) product.revision = "2"
      return reads <= 2
    }
    expect((await runPhotoSwitch(services, options)).skipped.product_not_published).toBe(1)
    expect(product.thumbnail).toBe("https://example.com/original.webp")
    expect(uploads).toHaveLength(0)
  })
  async function handleFixture() {
    product.handle = "test-product"
    product.thumbnail = "data:image/svg+xml,placeholder"
    product.images = [
      { id: "img_second", rank: 1, url: product.thumbnail },
      {
        id: "img_first",
        rank: 0,
        url: product.thumbnail,
        metadata: { alt: "Jar" },
      },
    ]
    const first = path.join(
      dir,
      "assets",
      "recipe",
      `${"a".repeat(64)}.cutout.png`,
    )
    for (const letter of ["b", "c"]) {
      await fs.copyFile(
        first,
        path.join(dir, "assets", "recipe", `${letter.repeat(64)}.cutout.png`),
      )
    }
    await fs.writeFile(
      path.join(dir, "manifest.csv"),
      header + row("first.webp", "a".repeat(64)) +
        row("second.webp", "b".repeat(64), "needs_review", "edge_halo") + row("extra.webp", "c".repeat(64)),
    )
    services.files.createFiles = async () => {
      const stored = {
        id: `file_${uploads.length}`,
        url: `https://example.com/${uploads.length}.cutout.png`,
      }
      uploads.push(stored)
      return stored
    }
    options = parsePhotoOptions([
      "--manifest",
      path.join(dir, "manifest.csv"),
      "--match-by-handle",
      "--include-needs-review",
      "--confirm",
    ])
  }
  it("maps manifest order to image rank, limits to existing rows and restores shared placeholders", async () => {
    await handleFixture()
    expect((await runPhotoSwitch(services, options)).applied).toBe(2)
    expect(product.images.map((i) => [i.id, i.url])).toEqual([
      ["img_first", "https://example.com/0.cutout.png"],
      ["img_second", "https://example.com/1.cutout.png"],
    ])
    expect(product.images[0].metadata?.alt).toBe("Jar")
    expect(product.thumbnail).toBe(product.images[0].url)
    expect((await runPhotoSwitch(services, options)).unchanged).toBe(2)
    expect(uploads).toHaveLength(2)
    await runPhotoSwitch(services, {
      ...options,
      revert: true,
      manifest: undefined,
    })
    expect(
      product.images.every((i) => i.url === "data:image/svg+xml,placeholder"),
    ).toBe(true)
    expect(product.thumbnail).toBe("data:image/svg+xml,placeholder")
    await runPhotoSwitch(services, options)
    expect(uploads).toHaveLength(2)
  })
  it("refuses handle matching before uploading when any matched product image is not a placeholder", async () => {
    await handleFixture()
    product.images[1].url = "https://example.com/real.webp"
    await expect(runPhotoSwitch(services, options)).rejects.toThrow(
      "handle_requires_placeholders",
    )
    expect(uploads).toHaveLength(0)
    expect(product.thumbnail).toBe("data:image/svg+xml,placeholder")
  })
  it("refuses handle matching for a real thumbnail even with placeholder gallery images", async () => {
    await handleFixture()
    product.thumbnail = "https://example.com/real-thumbnail.webp"
    await expect(runPhotoSwitch(services, options)).rejects.toThrow("handle_requires_placeholders")
    expect(uploads).toHaveLength(0)
  })
  it.each(["url", "alt", "thumbnail", "addition", "deletion", "rank", "metadata", "revision"])("preserves a concurrent staff %s edit during upload", async (kind) => {
    const create = services.files.createFiles
    services.files.createFiles = async (file) => {
      const result = await create(file)
      if (kind === "url") product.images[0].url = "https://example.com/staff.webp"
      if (kind === "alt") product.images[0].metadata = { alt: "Staff edited" }
      if (kind === "thumbnail") product.thumbnail = "https://example.com/staff.webp"
      if (kind === "addition") product.images.push({ id: "img_staff", url: "https://example.com/staff.webp" })
      if (kind === "deletion") product.images = []
      if (kind === "rank") product.images[0].rank = 3
      if (kind === "metadata") product.metadata = { staff: "edited" }
      if (kind === "revision") product.updated_at = "2026-10-12T01:00:00Z"
      return result
    }
    const edited = async () => structuredClone(product)
    const counts = await runPhotoSwitch(services, { ...options, confirm: true })
    if (kind === "url") expect(product.images[0].url).toBe("https://example.com/staff.webp")
    if (kind === "alt") expect(product.images[0].metadata?.alt).toBe("Staff edited")
    if (kind === "thumbnail") expect(product.thumbnail).toBe("https://example.com/staff.webp")
    if (kind === "addition") expect(product.images.some((i) => i.id === "img_staff")).toBe(true)
    expect(counts.skipped.product_changed).toBe(1)
    expect((await edited()).photoState).toBeUndefined()
    expect(uploads).toHaveLength(0)
  })
  it("keeps filename matching as default even when the manifest has a matching handle", async () => {
    await handleFixture()
    options.matchByHandle = false
    expect((await runPhotoSwitch(services, options)).applied).toBe(0)
    expect(uploads).toHaveLength(0)
  })
  it("does not shift later manifest rows into a rejected photo's rank", async () => {
    await handleFixture()
    options.includeNeedsReview = false
    expect((await runPhotoSwitch(services, options)).applied).toBe(1)
    expect(product.images[1].url).toBe("data:image/svg+xml,placeholder")
  })
  it("reports a validated dry run without uploading or changing a product", async () => {
    const counts = await runPhotoSwitch(services, options)
    expect(counts.applied).toBe(0)
    expect(counts.would_apply).toBe(1)
    expect(uploads).toHaveLength(0)
    expect(product.thumbnail).toBe("https://example.com/original.webp")
  })
  it("writes once, reuses the upload on repeat and reapply, and reverts without input files", async () => {
    options.confirm = true
    expect((await runPhotoSwitch(services, options)).applied).toBe(1)
    expect(product.thumbnail).toBe("https://example.com/one.cutout.png")
    expect((await runPhotoSwitch(services, options)).unchanged).toBe(1)
    expect(uploads).toHaveLength(1)
    expect(
      (
        await runPhotoSwitch(services, {
          ...options,
          revert: true,
          manifest: undefined,
        })
      ).applied,
    ).toBe(1)
    expect(product.thumbnail).toBe("https://example.com/original.webp")
    await runPhotoSwitch(services, options)
    expect(uploads).toHaveLength(1)
  })
  it("never uploads a forbidden photo", async () => {
    await fs.writeFile(
      path.join(dir, "manifest.csv"),
      header + row("original.webp", "a".repeat(64), "needs_review", "matting_timeout"),
    )
    const counts = await runPhotoSwitch(services, {
      ...options,
      confirm: true,
      includeNeedsReview: true,
    })
    expect(counts.skipped.matting_timeout).toBe(1)
    expect(uploads).toHaveLength(0)
  })
  it("leaves originals on missing assets and reports the count", async () => {
    await fs.rm(
      path.join(dir, "assets", "recipe", `${"a".repeat(64)}.cutout.png`),
    )
    const counts = await runPhotoSwitch(services, { ...options, confirm: true })
    expect(counts.missing_file).toBe(1)
    expect(product.images[0].url).toBe("https://example.com/original.webp")
  })
  it("refuses ambiguous manifests rather than choosing a row", async () => {
    await fs.appendFile(
      path.join(dir, "manifest.csv"),
      row("original.webp", "b".repeat(64)),
    )
    await expect(
      runPhotoSwitch(services, { ...options, confirm: true }),
    ).rejects.toThrow("manifest_ambiguous")
    expect(uploads).toHaveLength(0)
  })
  it("restores the same image ID and thumbnail to the latest alias after upload reuse", async () => {
    options.confirm = true
    await runPhotoSwitch(services, options)
    const alias = "https://example.com/alias.webp"
    product.images[0].url = alias
    product.thumbnail = alias
    await fs.appendFile(path.join(dir, "manifest.csv"), row("alias.webp", "a".repeat(64)))
    await runPhotoSwitch(services, options)
    expect(uploads).toHaveLength(1)
    await runPhotoSwitch(services, { ...options, revert: true, manifest: undefined })
    expect(product.images[0].url).toBe(alias)
    expect(product.thumbnail).toBe(alias)
  })
  it("does not delete a committed upload reused by a later product whose update fails", async () => {
    const second = { ...structuredClone(product), id: "prod_two", handle: "second-product" }
    const catalog = new Map([[product.id, product], [second.id, second]])
    services.products.listProducts = async (_, config) => config.skip ? [] : structuredClone([...catalog.values()])
    services.ledger.getState = async (p) => catalog.get(p.id)!.photoState ?? null
    services.ledger.compareAndSet = async (p, patch) => {
      if (p.id === second.id) throw new Error("fixture_failure")
      catalog.set(p.id, { ...catalog.get(p.id)!, ...structuredClone(patch) })
      return true
    }
    await expect(runPhotoSwitch(services, { ...options, confirm: true })).rejects.toThrow("product_update_failed")
    expect(uploads).toHaveLength(1)
    expect(catalog.get(product.id)!.images[0].url).toBe(uploads[0].url)
    expect(catalog.get(second.id)!.images[0].url).toBe(second.images[0].url)
  })
  it("keeps every product unchanged when equal digests have distinct historical upload URLs", async () => {
    options.confirm = true
    await runPhotoSwitch(services, options)
    const original = "https://example.com/original.webp"
    const secondOriginal: PhotoProduct = { id: "prod_two", handle: "second-product", thumbnail: original, metadata: {}, images: [{ id: "img_two", url: original }] }
    const secondUpload = { ...product.photoState!.uploads[0], cutout_url: "https://example.com/two.cutout.png", file_id: "file_two" }
    const second = { ...secondOriginal, ...applyPhotoEntries(secondOriginal, [{ ...secondUpload, original_url: original }])! }
    uploads.push({ id: secondUpload.file_id, url: secondUpload.cutout_url })
    const catalog = new Map([[product.id, product], [second.id, second]])
    services.products.listProducts = async (_, config) => config.skip ? [] : structuredClone([...catalog.values()])
    services.ledger.getState = async (p) => catalog.get(p.id)!.photoState ?? null
    services.ledger.compareAndSet = jest.fn(async (p, patch) => {
      catalog.set(p.id, { ...catalog.get(p.id)!, ...patch })
      return true
    })
    expect((await runPhotoSwitch(services, options)).unchanged).toBe(2)
    expect(services.ledger.compareAndSet).not.toHaveBeenCalled()
    expect(uploads).toHaveLength(2)
  })
  it("refuses an approved cutout carrying source metadata before public upload", async () => {
    const { asset, bytes } = await approvedFixture()
    const tagged = await sharp(bytes).withExif({ IFD0: { ImageDescription: "Private source record" } }).png().toBuffer()
    const digest = createHash("sha256").update(tagged).digest("hex")
    await fs.writeFile(asset, tagged)
    await fs.writeFile(options.manifest!, header + row("original.webp", "a".repeat(64), "auto_ok", "", "test-product", digest))
    expect((await runPhotoSwitch(services, options)).skipped.cutout_invalid).toBe(1)
    expect(uploads).toHaveLength(0)
  })
  it("cleans up an upload with a file ID but no valid URL", async () => {
    services.files.createFiles = async () => {
      uploads.push({ id: "file_invalid", url: "" })
      return uploads[0]
    }
    await expect(runPhotoSwitch(services, { ...options, confirm: true })).rejects.toThrow("product_update_failed")
    expect(uploads).toHaveLength(0)
    expect(product.images[0].url).toBe("https://example.com/original.webp")
  })
  it("removes a new upload if the atomic product update fails", async () => {
    services.ledger.compareAndSet = async () => {
      throw Error("database unavailable")
    }
    await expect(
      runPhotoSwitch(services, { ...options, confirm: true }),
    ).rejects.toThrow("product_update_failed")
    expect(uploads).toHaveLength(0)
    expect(product.images[0].url).toBe("https://example.com/original.webp")
  })
})

// Medusa's CLI may consume option flags instead of forwarding them in ExecArgs.args.
it("preserves raw script flags when the CLI consumes them, with or without the separator", () => {
  const argv = [
    "node",
    "medusa",
    "exec",
    "./src/scripts/apply-studio-photos.ts",
    "--",
    "--manifest",
    "manifest.csv",
    "--confirm",
  ]
  expect(parsePhotoOptions(photoScriptArgs([], argv))).toMatchObject({
    manifest: "manifest.csv",
    confirm: true,
  })
  expect(
    parsePhotoOptions(
      photoScriptArgs(
        [],
        argv.filter((a) => a !== "--"),
      ),
    ).confirm,
  ).toBe(true)
  expect(photoScriptArgs(["--revert"], ["node", "test"])).toEqual(["--revert"])
})
