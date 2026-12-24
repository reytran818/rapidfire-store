import { sortNewestFirst } from "../new-products"

const item = (title: string, listedAt: string, featured = false) => ({ title, listedAt, featured })

describe("sortNewestFirst (default catalog order)", () => {
  it("reads an import batch listed seconds apart A to Z, not Z to A", () => {
    const batch = [
      item("Zuava", "2026-10-10T14:40:41.111Z"),
      item("Zelli Pie", "2026-10-10T14:40:40.766Z"),
      item("Alien Mints", "2026-10-10T14:38:02.001Z"),
    ]
    expect(sortNewestFirst(batch).map((i) => i.title)).toEqual(["Alien Mints", "Zelli Pie", "Zuava"])
  })

  it("keeps a product listed on a later day first", () => {
    const list = [
      item("Apple", "2026-10-10T14:40:41.111Z"),
      item("Zebra", "2026-11-02T18:00:00.000Z"),
    ]
    expect(sortNewestFirst(list).map((i) => i.title)).toEqual(["Zebra", "Apple"])
  })

  it("groups by the store's day (Los Angeles), not UTC", () => {
    // 2026-11-03T05:00Z is still Nov 2 in Los Angeles: same day as the 18:00Z listing.
    const list = [
      item("Beta", "2026-11-03T05:00:00.000Z"),
      item("Alpha", "2026-11-02T18:00:00.000Z"),
    ]
    expect(sortNewestFirst(list).map((i) => i.title)).toEqual(["Alpha", "Beta"])
  })

  it("puts featured products first within the same day", () => {
    const list = [item("Apple", "2026-10-10T14:40:00Z"), item("Mango", "2026-10-10T14:41:00Z", true)]
    expect(sortNewestFirst(list).map((i) => i.title)).toEqual(["Mango", "Apple"])
  })

  it("puts products without a usable date last and does not mutate its input", () => {
    const list = [item("Undated", ""), item("Dated", "2026-10-10T14:40:00Z")]
    const copy = [...list]
    expect(sortNewestFirst(list).map((i) => i.title)).toEqual(["Dated", "Undated"])
    expect(list).toEqual(copy)
  })
})
