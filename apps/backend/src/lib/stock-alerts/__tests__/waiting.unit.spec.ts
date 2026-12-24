import { fakeContainer, fakeNotificationModule } from "../../email/__tests__/fakes"
import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { countWaiting, resetWaitingCache, summaryWithWaiting, WAITING_CACHE_MS } from "../waiting"
import { DAY_MS } from "../rules"

const NOW = Date.now()

async function world(rows: Array<{ product: string; status?: string; expiresInDays?: number }>) {
  const lifecycle = fakeLifecycleService()
  const w = fakeContainer({}, fakeNotificationModule(), { emailLifecycle: lifecycle.service })
  let n = 0
  for (const r of rows) {
    n += 1
    await (lifecycle.service as any).createStockAlerts({
      email: `p${n}@example.com`,
      customer_id: null,
      product_id: r.product,
      variant_id: `var_${n}`,
      status: r.status ?? "active",
      requested_at: new Date(NOW - 1000 * n),
      confirmed_at: new Date(NOW - 1000 * n),
      expires_at: new Date(NOW + (r.expiresInDays ?? 30) * DAY_MS),
      notified_at: null,
    })
  }
  return w.container as never
}

describe("waiting counts for staff", () => {
  beforeEach(() => resetWaitingCache())

  it("counts live requests per product and in total, and nothing else", async () => {
    const c = await world([
      { product: "prod_a" },
      { product: "prod_a" },
      { product: "prod_b" },
      { product: "prod_a", status: "sent" },
      { product: "prod_a", expiresInDays: -1 },
    ])
    expect(await countWaiting(c, ["prod_a", "prod_c"], NOW)).toEqual({ total: 2, store_total: 3, by_product: { prod_a: 2, prod_c: 0 } })
    const all = await countWaiting(c, undefined, NOW)
    expect(all.total).toBe(3)
    expect(Object.keys(all.by_product).sort()).toEqual(["prod_a", "prod_b"])
  })

  it("counts past 500 rows (paged, no silent cap)", async () => {
    const c = await world(Array.from({ length: 620 }, () => ({ product: "prod_a" })))
    expect((await countWaiting(c, ["prod_a"], NOW)).total).toBe(620)
  })

  it("reads the table once per window however many list requests ask, and again after it", async () => {
    const c = await world([{ product: "prod_a" }, { product: "prod_b" }])
    const svc = (c as any).resolve("emailLifecycle")
    const spy = jest.spyOn(svc, "listStockAlerts")
    await countWaiting(c, ["prod_a"], NOW)
    await countWaiting(c, ["prod_b"], NOW + 1000)
    await countWaiting(c, undefined, NOW + 2000)
    expect(spy).toHaveBeenCalledTimes(1)
    await countWaiting(c, ["prod_a"], NOW + WAITING_CACHE_MS + 1)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it("shares one read between different container objects (Medusa makes a new scope per request)", async () => {
    const a = await world([{ product: "prod_a" }])
    const svcA = (a as any).resolve("emailLifecycle")
    const spy = jest.spyOn(svcA, "listStockAlerts")
    const b = { resolve: (key: string) => (a as any).resolve(key) } as never
    await countWaiting(a, ["prod_a"], NOW)
    expect((await countWaiting(b, ["prod_a"], NOW + 500)).total).toBe(1)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("puts the store-wide waiting count into the server summary's lost demand, leaving the input untouched", () => {
    const summary = { needs_reorder: 1, lost_demand: { stockout_items: 2 } } as never
    const out = summaryWithWaiting(summary, 7) as any
    expect(out.lost_demand).toEqual({ stockout_items: 2, waiting_requests: 7 })
    expect((summary as any).lost_demand.waiting_requests).toBeUndefined()
    expect(summaryWithWaiting(summary, null)).toBe(summary)
  })
})
