import { fileStem, groupPhotos, type GroupPhoto } from "../grouping"
import type { PhotoScan } from "../schema"

const sig = (dhash: string, value: number) => ({ dhash, colour: Array(27).fill(value) })
const photo = (id: string, file_name: string, signature: GroupPhoto["signature"] = null): GroupPhoto => ({ id, file_name, signature })
const scanEntry = (image: number, group: string, brand = "", name = "", size = "") => ({
  image,
  brand_as_printed: brand,
  name_as_printed: name,
  size_as_printed: size,
  view: "front" as const,
  group,
  group_confidence: 0.9,
})

describe("bulk photo grouping", () => {
  it("reads product prefixes from file names and ignores camera names", () => {
    expect(fileStem("Moon_Melon-front.JPG")).toBe("moon melon")
    expect(fileStem("moon-melon (2).jpg")).toBe("moon melon")
    expect(fileStem("moon melon back 3.png")).toBe("moon melon")
    expect(fileStem("IMG_1234.HEIC")).toBeNull()
    expect(fileStem("PXL_20261011_101010.jpg")).toBeNull()
  })

  it("groups by file name without AI", () => {
    const groups = groupPhotos(
      [photo("a", "moon-melon-front.jpg"), photo("b", "moon-melon-back.jpg"), photo("c", "quiet-meadow.jpg"), photo("d", "IMG_1.jpg"), photo("e", "IMG_2.jpg")],
      null
    )
    expect(groups.map((g) => g.photo_ids)).toEqual([["a", "b"], ["c"], ["d"], ["e"]])
    expect(groups[0].reasons).toContain("same file name")
  })

  it("uses the label scan first, so a shared file prefix never merges two products", () => {
    const scan: PhotoScan = {
      photos: [
        scanEntry(1, "c0-p1", "SampleBrand", "Moon Melon", "1g"),
        scanEntry(2, "c0-p1", "", "", ""),
        scanEntry(3, "c0-p2", "SampleBrand", "Sun Berry", "1g"),
      ],
    }
    const groups = groupPhotos([photo("a", "batch-1.jpg"), photo("b", "batch-2.jpg"), photo("c", "batch-3.jpg")], scan)
    expect(groups.map((g) => g.photo_ids)).toEqual([["a", "b"], ["c"]])
    expect(groups[0].label).toBe("SampleBrand Moon Melon")
  })

  it("merges the same printed brand + name across scan calls, unless the sizes differ", () => {
    const scan: PhotoScan = {
      photos: [
        scanEntry(1, "c0-p1", "SampleBrand", "Moon Melon", "1g"),
        scanEntry(2, "c40-p1", "SampleBrand", "Moon Melon", "1g"),
        scanEntry(3, "c40-p2", "SampleBrand", "Moon Melon", "0.5g"),
      ],
    }
    const groups = groupPhotos([photo("a", "x.jpg"), photo("b", "y.jpg"), photo("c", "z.jpg")], scan)
    expect(groups.map((g) => g.photo_ids)).toEqual([["a", "b"], ["c"]])
  })

  it("joins a photo still on its own to one that looks the same", () => {
    const groups = groupPhotos(
      [photo("a", "IMG_1.jpg", sig("ffff0000ffff0000", 100)), photo("b", "IMG_2.jpg", sig("ffff0000ffff0001", 102)), photo("c", "IMG_3.jpg", sig("0000ffff0000ffff", 10))],
      null
    )
    expect(groups.map((g) => g.photo_ids)).toEqual([["a", "b"], ["c"]])
    expect(groups[0].reasons).toContain("looks alike")
  })
})
