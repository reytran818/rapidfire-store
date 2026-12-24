import { targetsFromRequest } from "../request-targets"

describe("targetsFromRequest", () => {
  it("reads the item from the path and from batch bodies, as a staff edit", () => {
    expect(targetsFromRequest("POST", "/admin/inventory-items/iitem_1/location-levels/sloc_1", { stocked_quantity: 3 })).toMatchObject({
      item_ids: ["iitem_1"],
      reason: "staff_edit",
    })
    const t = targetsFromRequest("POST", "/admin/inventory-items/location-levels/batch", {
      create: [{ inventory_item_id: "iitem_2", location_id: "sloc_1" }],
      update: [{ inventory_item_id: "iitem_3" }],
    })
    expect(t.item_ids.sort()).toEqual(["iitem_2", "iitem_3"])
  })
  it("ignores reads and unrelated routes", () => {
    expect(targetsFromRequest("GET", "/admin/inventory-items/iitem_1", {}).item_ids).toEqual([])
    expect(targetsFromRequest("POST", "/admin/products/prod_1", {}).item_ids).toEqual([])
  })
  it("finds the order and the return", () => {
    expect(targetsFromRequest("POST", "/admin/orders/order_1/fulfillments", {}).order_id).toBe("order_1")
    expect(targetsFromRequest("POST", "/admin/returns/return_1/receive/confirm", {}).return_id).toBe("return_1")
  })
})
