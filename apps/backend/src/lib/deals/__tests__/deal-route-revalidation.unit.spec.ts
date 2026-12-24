import { Modules } from "@medusajs/framework/utils"
import { POST } from "../../../api/admin/deals-fees/deals/[id]/route"

it("saving a deal status emits the revalidation event once, after the update", async () => {
  const order: string[] = []
  const service = {
    listDeals: jest.fn(async () => [{ id: "extracts-3g", title: "Deal", status: "active", variations: [] }]),
    updateDeals: jest.fn(async () => { order.push("update"); return { id: "extracts-3g", status: "draft" } }),
  }
  const emit = jest.fn(async () => { order.push("emit") })
  const req = {
    params: { id: "extracts-3g" },
    body: { status: "draft" },
    scope: { resolve: (key: string) => (key === Modules.EVENT_BUS ? { emit } : service) },
  }
  const res = { json: jest.fn() }
  await POST(req as never, res as never)
  expect(order).toEqual(["update", "emit"])
  expect(emit).toHaveBeenCalledWith({ name: "deals.deal.updated", data: { id: "extracts-3g" } })
  expect(res.json).toHaveBeenCalledWith({ deal: { id: "extracts-3g", status: "draft" }, warnings: [] })
})

it("a refused save emits nothing", async () => {
  const emit = jest.fn()
  const service = { listDeals: jest.fn(async () => []), updateDeals: jest.fn() }
  const req = { params: { id: "nope" }, body: { status: "draft" }, scope: { resolve: (key: string) => (key === Modules.EVENT_BUS ? { emit } : service) } }
  await expect(POST(req as never, { json: jest.fn() } as never)).rejects.toThrow("Deal not found")
  expect(emit).not.toHaveBeenCalled()
})
