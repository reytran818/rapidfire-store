import type { CatalogIndex, IndexItem, IndexVariant } from "../../restock/types"
import { buildDigest, hasContent, renderLowStockDigest } from "../digest"
import { countStates, evaluateStock, parseThreshold, resolveThreshold, stateOf } from "../evaluate"
import { loadEmailRuntimeConfig } from "../../../email/config"
import { deliverDigest, isDigestWindow } from "../run"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { fakeNotificationModule } from "../../../email/__tests__/fakes"

const variant = (over: Partial<IndexVariant> = {}): IndexVariant => ({
  variant_id: "v1",
  variant_sku: "v1-sku",
  variant_title: "1 unit",
  denomination: "1",
  required_quantity: 1,
  product_id: "p1",
  product_handle: "p1",
  product_title: "Product One",
  product_status: "published",
  product_threshold: null,
  variant_threshold: null,
  manage_inventory: true,
  ...over,
})
const item = (id: string, stocked: number | null, reserved: number, variants: IndexVariant[]): IndexItem => ({
  inventory_item_id: id,
  sku: `${id}-sku`,
  title: id,
  stocked,
  reserved,
  variants,
})

describe("thresholds", () => {
  it("keeps the product fallback separate from the effective variant level after saving 20 with an override of 10", () => {
    const pool = item("a", 15, 0, [variant({ product_threshold: 5, variant_threshold: 10 })])
    pool.variants[0].product_threshold = 20
    const [row] = evaluateStock({ items: [pool] }, 5)
    expect(row).toMatchObject({ product_threshold: 20, threshold: 10, threshold_source: "variant", state: "ok" })
    pool.variants[0].product_threshold = null
    expect(evaluateStock({ items: [pool] }, 5)[0]).toMatchObject({ product_threshold: null, threshold: 10, state: "ok" })
  })
  it("parses numbers and numeric text, rejects the rest", () => {
    expect(parseThreshold(3)).toBe(3)
    expect(parseThreshold("7")).toBe(7)
    expect(parseThreshold(" 2 ")).toBe(2)
    expect(parseThreshold("")).toBeNull()
    expect(parseThreshold(null)).toBeNull()
    expect(parseThreshold(-1)).toBeNull()
    expect(parseThreshold("abc")).toBeNull()
  })
  it("variant beats product beats the store default; a pool uses the largest variant setting", () => {
    expect(resolveThreshold(item("a", 1, 0, [variant()]), 5)).toEqual({ threshold: 5, source: "default" })
    expect(resolveThreshold(item("a", 1, 0, [variant({ product_threshold: "9" })]), 5)).toEqual({ threshold: 9, source: "product" })
    expect(resolveThreshold(item("a", 1, 0, [variant({ product_threshold: 9, variant_threshold: 2 })]), 5)).toEqual({ threshold: 2, source: "variant" })
    expect(
      resolveThreshold(item("a", 1, 0, [variant({ variant_id: "x", variant_threshold: 2 }), variant({ variant_id: "y", variant_threshold: 6 })]), 5).threshold
    ).toBe(6)
  })
  it("zero is a real setting: only out of stock alerts", () => {
    const r = evaluateStock({ items: [item("a", 1, 0, [variant({ product_threshold: 0 })])] }, 5)
    expect(r[0].state).toBe("ok")
  })
})

describe("evaluateStock", () => {
  const index: CatalogIndex = {
    items: [
      item("ok", 20, 0, [variant({ product_id: "p_ok", product_title: "Plenty" })]),
      item("low", 6, 2, [variant({ product_id: "p_low", product_title: "Few" })]), // available 4 <= 5
      item("edge", 5, 0, [variant({ product_id: "p_edge", product_title: "Edge" })]), // exactly at the level
      item("out", 3, 3, [variant({ product_id: "p_out", product_title: "Gone" })]), // available 0
      item("negative", 1, 4, [variant({ product_id: "p_neg", product_title: "Oversold" })]),
      item("draft", 0, 0, [variant({ product_status: "draft" })]),
      item("unmanaged", 0, 0, [variant({ manage_inventory: false })]),
      item("nolevel", null, 0, [variant()]),
      item("novariant", 0, 0, []),
      item("pool", 3, 0, [variant({ variant_id: "a", variant_title: "1/8" }), variant({ variant_id: "b", variant_title: "1/4", required_quantity: 2 })]),
    ],
  }
  const rows = evaluateStock(index, 5)
  const byId = Object.fromEntries(rows.map((r) => [r.inventory_item_id, r]))
  it("classifies by available = stocked - reserved against the level", () => {
    expect(byId.ok.state).toBe("ok")
    expect(byId.low).toMatchObject({ state: "low", available: 4 })
    expect(byId.edge.state).toBe("low")
    expect(byId.out.state).toBe("out")
    expect(byId.negative).toMatchObject({ state: "out", available: -3 })
  })
  it("ignores drafts, unmanaged variants and items with no variant, but never a missing stock level", () => {
    expect(Object.keys(byId).sort()).toEqual(["edge", "low", "negative", "nolevel", "ok", "out", "pool"])
  })
  it("a published managed item with no level is no_stock_level (unknown, not out) and is counted", () => {
    expect(byId.nolevel).toMatchObject({ state: "no_stock_level", stocked: 0, available: 0 })
    expect(byId.nolevel.sizes.every((s) => s.purchasable_units === null)).toBe(true)
    expect(countStates(rows)).toEqual({ out: 2, low: 3, ok: 1, no_stock_level: 1 })
  })
  it("labels a pool as shared stock", () => {
    expect(byId.pool.label).toMatch(/shared stock/)
    expect(byId.pool.is_pool).toBe(true)
  })
  it("stateOf boundaries", () => {
    expect(stateOf(0, 5)).toBe("out")
    expect(stateOf(1, 5)).toBe("low")
    expect(stateOf(5, 5)).toBe("low")
    expect(stateOf(6, 5)).toBe("ok")
  })
})

describe("digest", () => {
  const rows = evaluateStock(
    {
      items: [
        item("a", 0, 0, [variant({ product_title: "Zero" })]),
        item("b", 2, 0, [variant({ product_title: "Two", variant_id: "b" })]),
        item("c", 50, 0, [variant({ product_title: "Fine", variant_id: "c" })]),
        item("d", null, 0, [variant({ product_title: "Nolevel", variant_id: "d" })]),
      ],
    },
    5
  )
  const config = { backendUrl: "http://localhost:9100", storefrontUrl: "http://localhost:8000", complianceFooter: "x", supportEmail: null } as never

  it("separates newly out of stock, out and low; skips items that are fine", () => {
    const d = buildDigest(rows, new Set(["a-id"].concat("a")))
    expect(d.counts).toEqual({ out: 1, low: 1, no_stock_level: 1 })
    expect(d.no_level.map((r) => r.inventory_item_id)).toEqual(["d"])
    expect(d.newly_out.map((r) => r.inventory_item_id)).toEqual(["a"])
    expect(hasContent(d)).toBe(true)
  })
  it("an item with only a missing level still makes the digest worth sending", () => {
    const only = evaluateStock({ items: [item("n", null, 0, [variant()])] }, 5)
    expect(hasContent(buildDigest(only, new Set()))).toBe(true)
  })
  it("has no content when everything is fine", () => {
    expect(hasContent(buildDigest(rows.filter((r) => r.state === "ok"), new Set()))).toBe(false)
  })
  it("renders subject, html and text with the numbers and a link to the page", () => {
    const e = renderLowStockDigest(buildDigest(rows, new Set(["a"])), "2026-10-11", config)
    expect(e.subject).toBe("Low stock: 1 out, 1 low, 1 no level (2026-10-11)")
    expect(e.text).toMatch(/No stock level \(1\)/)
    expect(e.text).toMatch(/Newly out of stock \(1\)/)
    expect(e.text).toMatch(/Two/)
    expect(e.html).toMatch(/\/app\/low-stock/)
  })
  it("caps long lists", () => {
    const many = Array.from({ length: 60 }, (_, i) => item(`i${i}`, 0, 0, [variant({ product_title: `P${i}`, variant_id: `v${i}` })]))
    const e = renderLowStockDigest(buildDigest(evaluateStock({ items: many }, 5), new Set()), "d", config)
    expect(e.text).toMatch(/and 20 more/)
  })
})

describe("digest window", () => {
  it("opens at 08:00 Los Angeles time regardless of the server zone", () => {
    expect(isDigestWindow(Date.UTC(2026, 9, 11, 14, 59), 8)).toBe(false) // 07:59 PDT
    expect(isDigestWindow(Date.UTC(2026, 9, 11, 15, 0), 8)).toBe(true) // 08:00 PDT
    expect(isDigestWindow(Date.UTC(2026, 0, 11, 15, 59), 8)).toBe(false) // 07:59 PST
    expect(isDigestWindow(Date.UTC(2026, 0, 11, 16, 0), 8)).toBe(true) // 08:00 PST
  })
})

describe("deliverDigest: once per recipient per Los Angeles day", () => {

  const config = loadEmailRuntimeConfig({
    NODE_ENV: "test",
    EMAIL_PROVIDER: "local",
    STAFF_ALERT_EMAILS: "one@example.com,two@example.com",
  } as never)
  const lowRows = evaluateStock({ items: [item("a", 1, 0, [variant({ product_title: "Few" })])] }, 5)
  const day1 = Date.UTC(2026, 9, 11, 16, 0) // 09:00 Los Angeles
  const containerWith = (module: unknown) => ({
    resolve: (key: string) =>
      key === "emailLifecycle" ? { listEmailSuppressions: async () => [] } : key === Modules.LOCKING ? { execute: async (_key: string, job: () => Promise<unknown>) => job() } : key === Modules.NOTIFICATION ? module : key === ContainerRegistrationKeys.LOGGER ? { info() {}, warn() {}, error() {} } : undefined,
  })

  it("sends to each recipient once, even if the job runs again that day", async () => {
    const notifications = fakeNotificationModule()
    const container = containerWith(notifications.module)
    const first = await deliverDigest(container, lowRows, new Set(), config, day1)
    const second = await deliverDigest(container, lowRows, new Set(), config, day1 + 3 * 3_600_000)
    expect(first).toMatchObject({ status: "sent", sent: 2, skipped: 0 })
    expect(second).toMatchObject({ status: "sent", sent: 0, skipped: 2 })
    expect(notifications.delivered).toHaveLength(2)
  })

  it("sends again the next Los Angeles day", async () => {
    const notifications = fakeNotificationModule()
    const container = containerWith(notifications.module)
    await deliverDigest(container, lowRows, new Set(), config, day1)
    const next = await deliverDigest(container, lowRows, new Set(), config, day1 + 24 * 3_600_000)
    expect(next.sent).toBe(2)
  })

  it("sends nothing when nothing is low, and nothing without recipients", async () => {
    const notifications = fakeNotificationModule()
    const container = containerWith(notifications.module)
    const fine = evaluateStock({ items: [item("a", 50, 0, [variant()])] }, 5)
    expect((await deliverDigest(container, fine, new Set(), config, day1)).status).toBe("nothing_low")
    expect((await deliverDigest(container, lowRows, new Set(), { ...config, staffRecipients: [] }, day1)).status).toBe("no_recipients")
    expect(notifications.delivered).toHaveLength(0)
  })

  it("a failed send is retried by the next run, a sent one is not repeated", async () => {
    const notifications = fakeNotificationModule({ failWith: "boom" })
    const container = containerWith(notifications.module)
    const failed = await deliverDigest(container, lowRows, new Set(), { ...config, staffRecipients: ["one@example.com"] }, day1)
    expect(failed).toMatchObject({ sent: 0, failed: 1 })
    notifications.setFailure(undefined)
    const retry = await deliverDigest(container, lowRows, new Set(), { ...config, staffRecipients: ["one@example.com"] }, day1 + 1800_000)
    expect(retry.sent).toBe(1)
  })
})

describe("half-gram stock displays", () => {
  it("compares gram stock with gram thresholds and keeps half-grams exact", () => {
    const pool = { ...item("flower", 9, 2, [variant({ product_threshold: 3.5 })]), stock_unit: "half_gram" as const }
    const row = evaluateStock({ items: [pool] })[0]
    expect(row).toMatchObject({ stocked: 4.5, reserved: 1, available: 3.5, threshold: 3.5, state: "low", unit: "g" })
  })
})
