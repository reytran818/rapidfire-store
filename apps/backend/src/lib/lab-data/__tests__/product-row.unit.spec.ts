import { atWarehouse, availableTotal, photoStateOf } from "../product-row"

describe("atWarehouse", () => {
  it("keeps only the levels held at the given location", () => {
    const levels = [
      { location_id: "sloc_warehouse", stocked_quantity: 3 },
      { location_id: "sloc_other", stocked_quantity: 9 },
    ]
    expect(atWarehouse(levels, "sloc_warehouse")).toEqual([{ location_id: "sloc_warehouse", stocked_quantity: 3 }])
  })

  it("returns nothing when the location has no level", () => {
    expect(atWarehouse([{ location_id: "sloc_other", stocked_quantity: 9 }], "sloc_warehouse")).toEqual([])
    expect(atWarehouse(null, "sloc_warehouse")).toEqual([])
  })
})

describe("photoStateOf", () => {
  it("is cutout when a cut-out photo dimension record describes the URL in use", () => {
    expect(
      photoStateOf({
        thumbnail: "https://cdn.example.com/a.webp",
        metadata: { product_photo_dimensions: [{ url: "https://cdn.example.com/a.webp", width: 800, height: 800 }] },
      })
    ).toBe("cutout")
  })

  it("is original when the cut-out record names a different URL than the thumbnail (the photo was replaced)", () => {
    expect(
      photoStateOf({
        thumbnail: "https://cdn.example.com/new-original.jpg",
        metadata: { product_photo_dimensions: [{ url: "https://cdn.example.com/a.webp", width: 800, height: 800 }] },
      })
    ).toBe("original")
  })

  it("is original when the product has photos but no cut-out was applied", () => {
    expect(photoStateOf({ thumbnail: "https://cdn.example.com/orig.jpg", metadata: {} })).toBe("original")
    expect(photoStateOf({ thumbnail: "https://cdn.example.com/orig.jpg", metadata: { product_photo_dimensions: [] } })).toBe("original")
  })

  it("is none when the product has no photo at all", () => {
    expect(photoStateOf({ thumbnail: null, metadata: null })).toBe("none")
    expect(photoStateOf({ thumbnail: null, metadata: {} })).toBe("none")
  })

  it("ignores a malformed dimension record", () => {
    expect(photoStateOf({ thumbnail: "https://cdn.example.com/x.jpg", metadata: { product_photo_dimensions: "nope" } })).toBe("original")
  })
})

describe("availableTotal", () => {
  const WAREHOUSE = "sloc_warehouse"

  it("sums available units once per distinct inventory item (a shared pool is one item)", () => {
    const pool = { id: "iitem_pool", location_levels: [{ location_id: WAREHOUSE, stocked_quantity: 10, reserved_quantity: 2 }] }
    const single = { id: "iitem_eighth", location_levels: [{ location_id: WAREHOUSE, stocked_quantity: 4, reserved_quantity: 0 }] }
    expect(
      availableTotal(
        [
          { inventory_items: [{ inventory: pool }] },
          { inventory_items: [{ inventory: pool }] },
          { inventory_items: [{ inventory: single }] },
        ],
        WAREHOUSE
      )
    ).toBe(12)
  })

  it("counts only the warehouse's level, never stock held at another location", () => {
    const item = {
      id: "iitem_pool",
      location_levels: [
        { location_id: WAREHOUSE, stocked_quantity: 10, reserved_quantity: 2 },
        { location_id: "sloc_other", stocked_quantity: 50, reserved_quantity: 0 },
      ],
    }
    expect(availableTotal([{ inventory_items: [{ inventory: item }] }], WAREHOUSE)).toBe(8)
  })

  it("counts an item with no level at the warehouse as zero there", () => {
    const item = { id: "iitem_x", location_levels: [{ location_id: "sloc_other", stocked_quantity: 9, reserved_quantity: 0 }] }
    expect(availableTotal([{ inventory_items: [{ inventory: item }] }], WAREHOUSE)).toBe(0)
  })

  it("never counts a negative level and treats missing levels as zero", () => {
    expect(
      availableTotal(
        [
          { inventory_items: [{ inventory: { id: "a", location_levels: [{ location_id: WAREHOUSE, stocked_quantity: 1, reserved_quantity: 3 }] } }] },
          { inventory_items: [{ inventory: { id: "b", location_levels: null } }] },
          { inventory_items: null },
        ],
        WAREHOUSE
      )
    ).toBe(0)
  })

  it("is null when no variant links an inventory item (stock not tracked)", () => {
    expect(availableTotal([{ inventory_items: [] }, { inventory_items: null }], WAREHOUSE)).toBeNull()
  })
})
