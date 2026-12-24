import sharp from "sharp"
import {
  selectionReason,
  imageFileName,
  validateAlpha,
  prepareCutout,
  applyPhotoEntries,
  revertPhotoEntries,
  samePhotoSnapshot,
  requireHandlePlaceholders,
  type PhotoProduct,
  type PhotoEntry,
} from "../apply-studio-photos-rules"

const row = {
  file: "original.webp",
  source_sha256: "a".repeat(64),
  status: "auto_ok",
  reasons: "",
}
const entry: PhotoEntry = {
  original_url: "https://example.com/original.webp",
  source_sha256: "a".repeat(64),
  cutout_sha256: "b".repeat(64),
  cutout_url: "https://example.com/cutout.webp",
  file_id: "file_cutout",
  width: 370,
  height: 420,
}
const product: PhotoProduct = {
  id: "prod_one",
  thumbnail: entry.original_url,
  metadata: { other: "kept" },
  images: [
    { id: "img_one", url: entry.original_url, metadata: { alt: "Glass jar" } },
    {
      id: "img_two",
      url: "https://example.com/untouched.webp",
      metadata: null,
    },
  ],
}

// Catches accidental opt-in of review photos or a safety reason bypass.
describe("cut-out selection", () => {
  it("selects auto_ok only by default", () => {
    expect(selectionReason(row, false)).toBeNull()
    expect(selectionReason({ ...row, status: "needs_review" }, false)).toBe(
      "needs_review",
    )
    expect(selectionReason({ ...row, status: "needs_review" }, true)).toBeNull()
    expect(selectionReason({ ...row, status: "failed" }, true)).toBe(
      "status_failed",
    )
  })
  it.each(["matting_trimap_missing", "alpha_coverage", "matting_timeout"])(
    "never selects %s even for preview",
    (reason) => {
      expect(
        selectionReason({ ...row, reasons: `edge_halo|${reason}` }, true),
      ).toBe(reason)
      expect(
        selectionReason(
          { ...row, status: "needs_review", reasons: reason },
          true,
        ),
      ).toBe(reason)
    },
  )
  it("matches the decoded URL filename, ignoring query parameters", () => {
    expect(imageFileName("https://example.com/folder/original.webp?x=1")).toBe(
      "original.webp",
    )
    expect(imageFileName("https://example.com/a%20b.webp")).toBe("a b.webp")
    expect(imageFileName("not a URL")).toBeNull()
  })
})

// Catches uploading opaque, empty or badly framed assets, using real decodes.
describe("alpha safety checks", () => {
  const rgba = async (alpha: number[]) => {
    const pixels = Buffer.from(alpha.flatMap((a) => [40, 50, 60, a]))
    return sharp(pixels, { raw: { width: 3, height: 3, channels: 4 } })
      .png()
      .toBuffer()
  }
  it("accepts a visible product with transparent corners and returns natural dimensions", async () => {
    await expect(
      validateAlpha(await rgba([0, 0, 0, 0, 255, 0, 0, 0, 0])),
    ).resolves.toEqual({ width: 3, height: 3 })
  })
  it("refuses a file without an alpha channel", async () => {
    const data = await sharp({
      create: { width: 3, height: 3, channels: 3, background: "white" },
    })
      .png()
      .toBuffer()
    await expect(validateAlpha(data)).rejects.toThrow("alpha_missing")
  })
  it.each([
    ["alpha_empty", [0, 0, 0, 0, 0, 0, 0, 0, 0]],
    ["alpha_opaque", [255, 255, 255, 255, 255, 255, 255, 255, 255]],
    ["corners_opaque", [1, 0, 0, 0, 255, 0, 0, 0, 0]],
  ])("refuses %s", async (reason, alpha) => {
    await expect(validateAlpha(await rgba(alpha as number[]))).rejects.toThrow(
      reason as string,
    )
  })
})

// Catches losing originals, image ids, alt metadata or an unrelated image on apply/revert.
describe("apply and revert plans", () => {
  it("keeps all images and alt text while recording the original thumbnail and source hash", () => {
    const changed = applyPhotoEntries(product, [entry])!
    expect(changed.thumbnail).toBe(entry.cutout_url)
    expect(changed.images).toEqual([
      { id: "img_one", url: entry.cutout_url, metadata: { alt: "Glass jar" } },
      {
        id: "img_two",
        url: "https://example.com/untouched.webp",
        metadata: null,
      },
    ])
    expect(changed.metadata.other).toBe("kept")
    expect(changed.photoState.active.thumbnail?.original_url).toBe(
      entry.original_url,
    )
    expect(changed.photoState.uploads[0].source_sha256).toBe(
      "a".repeat(64),
    )
  })
  it("is unchanged on repeat apply and repeat revert, and reuses its original after reapply", () => {
    const applied = { ...product, ...applyPhotoEntries(product, [entry])! }
    expect(applyPhotoEntries(applied, [entry])).toBeNull()
    const reverted = { ...applied, ...revertPhotoEntries(applied)! }
    expect(reverted.images).toEqual(product.images)
    expect(reverted.thumbnail).toBe(product.thumbnail)
    expect(revertPhotoEntries(reverted)).toBeNull()
    const again = applyPhotoEntries(reverted, [entry])!
    expect(again.photoState.active.thumbnail?.original_url).toBe(
      product.thumbnail,
    )
    expect(again.photoState.uploads).toHaveLength(1)
  })
  it("reverts without the manifest or local assets and preserves later unrelated images", () => {
    const applied = { ...product, ...applyPhotoEntries(product, [entry])! }
    applied.images.push({
      id: "img_new",
      url: "https://example.com/new.webp",
      metadata: null,
    })
    const reverted = revertPhotoEntries(applied)!
    expect(reverted.images.map((i) => i.url)).toEqual([
      entry.original_url,
      "https://example.com/untouched.webp",
      "https://example.com/new.webp",
    ])
    expect(reverted.photoState.uploads[0].file_id).toBe(
      "file_cutout",
    )
    expect(revertPhotoEntries(product)).toBeNull()
  })
  it("preserves a null thumbnail and restores thumbnail-only products", () => {
    const noThumb = { ...product, thumbnail: null }
    const applied = { ...noThumb, ...applyPhotoEntries(noThumb, [entry])! }
    expect(revertPhotoEntries(applied)!.thumbnail).toBeNull()
    const thumbOnly = { ...product, images: [] }
    expect(
      revertPhotoEntries({
        ...thumbOnly,
        ...applyPhotoEntries(thumbOnly, [entry])!,
      })!.thumbnail,
    ).toBe(product.thumbnail)
  })
  it("does not change a thumbnail that was not selected", () => {
    const different = {
      ...product,
      thumbnail: "https://example.com/unswitched.webp",
    }
    expect(applyPhotoEntries(different, [entry])!.thumbnail).toBe(
      different.thumbnail,
    )
  })
  it("refuses corrupt saved state instead of overwriting the originals", () => {
    expect(() =>
      applyPhotoEntries(
        { ...product, photoState: { version: 9 } as never },
        [entry],
      ),
    ).toThrow("photo_state_invalid")
  })
})

it("restores each image's own original when distinct filenames share the same uploaded cut-out", () => {
  const second = { ...entry, original_url: "https://example.com/alias.webp" }
  const aliases = {
    ...product,
    thumbnail: second.original_url,
    images: [product.images[0], { id: "img_alias", url: second.original_url }],
  }
  const applied = {
    ...aliases,
    ...applyPhotoEntries(aliases, [entry, second])!,
  }
  expect(revertPhotoEntries(applied)!.images.map((i) => i.url)).toEqual([
    entry.original_url,
    second.original_url,
  ])
  expect(revertPhotoEntries(applied)!.thumbnail).toBe(second.original_url)
})

// Review regressions: private storage and the same image ID after a staff replacement.
it("never places rollback URLs, hashes or file IDs in public metadata", () => {
  const update = applyPhotoEntries(product, [entry])!
  expect(update.metadata.product_photos).toBeUndefined()
  expect(JSON.stringify(update.metadata)).not.toContain(entry.source_sha256)
  expect(JSON.stringify(update.metadata)).not.toContain(entry.file_id)
})
it("restores the latest staff predecessor for the same ID and thumbnail after a second apply", () => {
  const first = { ...product, ...applyPhotoEntries(product, [entry])! }
  const alias = { ...entry, original_url: "https://example.com/alias.webp" }
  first.images[0].url = alias.original_url
  first.thumbnail = alias.original_url
  const second = { ...first, ...applyPhotoEntries(first, [alias])! }
  const restored = revertPhotoEntries(second)!
  expect(restored.images[0].url).toBe(alias.original_url)
  expect(restored.thumbnail).toBe(alias.original_url)
})

it("keeps an independently edited thumbnail when only a gallery image is reapplied", () => {
  const first = { ...product, ...applyPhotoEntries(product, [entry])! }
  first.thumbnail = "https://example.com/staff-thumbnail.webp"
  first.images[0].url = entry.original_url
  const second = { ...first, ...applyPhotoEntries(first, [entry])! }
  expect(revertPhotoEntries(second)!.thumbnail).toBe(first.thumbnail)
})

it("rejects legacy rollback metadata instead of silently treating it as public dimensions", () => {
  expect(() => applyPhotoEntries({ ...product, metadata: { product_photos: {} } }, [entry])).toThrow("photo_metadata_requires_migration")
})
it("retains the original predecessor when replacing an active cutout with another cutout", () => {
  const applied = { ...product, ...applyPhotoEntries(product, [entry])! }
  const replacement = { ...entry, original_url: entry.cutout_url, cutout_url: "https://example.com/new-cutout.webp", cutout_sha256: "c".repeat(64) }
  const again = { ...applied, ...applyPhotoEntries(applied, [replacement])! }
  expect(revertPhotoEntries(again)!.images[0].url).toBe(entry.original_url)
  expect(revertPhotoEntries(again)!.thumbnail).toBe(entry.original_url)
})
it("projects dimensions for current URLs only, and preserves unrelated metadata on revert", () => {
  const applied = { ...product, ...applyPhotoEntries(product, [entry])! }
  expect(applied.metadata.product_photo_dimensions).toEqual([{ url: entry.cutout_url, width: entry.width, height: entry.height }])
  applied.metadata.staff = "kept"
  const reverted = revertPhotoEntries(applied)!
  expect(reverted.metadata).toEqual({ other: "kept", staff: "kept", product_photo_dimensions: [] })
})

it("handles an omitted thumbnail without treating an absent active record as a match", () => {
  const noThumbnail = { ...product, thumbnail: undefined }
  const applied = { ...noThumbnail, ...applyPhotoEntries(noThumbnail, [entry])! }
  expect(applied.thumbnail).toBeNull()
  expect(revertPhotoEntries(applied)!.thumbnail).toBeNull()
})

it("detects an ABA staff edit even when the URL and millisecond timestamp are unchanged", () => {
  const before = { ...product, revision: "100", images: product.images.map((i) => ({ ...i, revision: "100" })) }
  const productEdit = { ...before, revision: "101" }
  const imageEdit = { ...before, images: before.images.map((i) => ({ ...i, revision: "101" })) }
  expect(samePhotoSnapshot(before, productEdit)).toBe(false)
  expect(samePhotoSnapshot(before, imageEdit)).toBe(false)
})

it("strips embedded metadata while retaining alpha and honoring orientation dimensions", async () => {
  const pixels = Buffer.alloc(3 * 5 * 4)
  pixels.set([50, 60, 70, 255], (2 * 3 + 1) * 4)
  const source = await sharp(pixels, { raw: { width: 3, height: 5, channels: 4 } }).withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { ImageDescription: "Private source record" } }).png().toBuffer()
  const output = await prepareCutout(source, "image/png")
  expect(output.width).toBe(5)
  expect(output.height).toBe(3)
  expect((await sharp(output.data).metadata()).exif).toBeUndefined()
  await expect(validateAlpha(output.data)).resolves.toEqual({ width: 5, height: 3 })
})

it("retains actual upload records and current dimensions when an equal digest has a different file URL", () => {
  const first = { ...product, ...applyPhotoEntries(product, [entry])! }
  first.images[0].url = entry.original_url
  first.thumbnail = entry.original_url
  const second = { ...entry, cutout_url: "https://example.com/second.cutout.webp", file_id: "file_second" }
  const update = applyPhotoEntries(first, [second])!
  expect(update.photoState.uploads).toHaveLength(2)
  expect(update.metadata.product_photo_dimensions).toEqual([{ url: second.cutout_url, width: entry.width, height: entry.height }])
})

it("requires a recorded data predecessor for every real handle-matched thumbnail exception", () => {
  const placeholder = "data:image/svg+xml,placeholder"
  const emptyThumbnail = { ...product, thumbnail: null, images: [{ id: "img_one", url: placeholder }] }
  expect(() => requireHandlePlaceholders(emptyThumbnail)).not.toThrow()
  const applied = { ...emptyThumbnail, ...applyPhotoEntries(emptyThumbnail, [{ ...entry, original_url: placeholder, image_ids: ["img_one"] }], true)! }
  expect(() => requireHandlePlaceholders(applied)).toThrow("handle_requires_placeholders")
})
