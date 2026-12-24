import { hadCapturedMoney } from "../follow-up"
import { inView, isImportedHistory } from "../order-views"
import { loadTesterFilter } from "../notes"
import { correctTracking } from "../../tracking/correct"
import { fulfilOrder, labelFor, openFulfillments, planFulfilment, shipOrder, toOrderForActions } from "../order-actions"

const base = (over: Record<string, unknown> = {}) =>
  toOrderForActions({
    id: "order_1",
    display_id: 7,
    status: "pending",
    items: [
      { id: "li_1", quantity: 3, detail: { quantity: 3, fulfilled_quantity: 1 } },
      { id: "li_2", quantity: 1, detail: { quantity: 1, fulfilled_quantity: 1 } },
    ],
    shipping_methods: [{ shipping_option_id: "so_1" }],
    fulfillments: [],
    ...over,
  })

describe("bulk order actions: planning", () => {
  it("fulfils only what is left on each line", () => {
    expect(planFulfilment(base())).toEqual([{ id: "li_1", quantity: 2 }])
  })

  it("plans nothing for canceled or archived orders, or when everything is fulfilled", () => {
    expect(planFulfilment(base({ status: "canceled" }))).toEqual([])
    expect(planFulfilment(base({ status: "archived" }))).toEqual([])
    expect(planFulfilment(base({ items: [{ id: "li", quantity: 1, detail: { quantity: 1, fulfilled_quantity: 1 } }] }))).toEqual([])
  })

  it("only open fulfillments (not shipped, not canceled) are shippable", () => {
    const order = base({
      fulfillments: [
        { id: "f1", shipped_at: null, canceled_at: null, items: [{ line_item_id: "li_1", quantity: 2 }], labels: [] },
        { id: "f2", shipped_at: "2026-01-01T00:00:00Z", canceled_at: null, items: [], labels: [] },
        { id: "f3", shipped_at: null, canceled_at: "2026-01-01T00:00:00Z", items: [], labels: [] },
      ],
    })
    expect(openFulfillments(order).map((f) => f.id)).toEqual(["f1"])
  })

  it("builds the tracking label staff typed, with a carrier link, or none", () => {
    expect(labelFor({})).toBeNull()
    expect(labelFor({ tracking_number: "  " })).toBeNull()
    expect(labelFor({ tracking_number: "1z999aa10123456784" })).toEqual({
      tracking_number: "1Z999AA10123456784",
      tracking_url: "https://www.ups.com/track?tracknum=1Z999AA10123456784",
      label_url: "",
    })
    expect(() => labelFor({ carrier: "ups", tracking_number: "123" })).toThrow(/UPS/)
    expect(labelFor({ carrier: "other", tracking_number: "AB-123456" })?.tracking_url).toContain("17track")
  })

  it("the fulfil action respects the Cash App rule and runs Medusa's workflows, never direct writes", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs")
    const { join } = require("node:path") as typeof import("node:path")
    const src = readFileSync(join(__dirname, "..", "order-actions.ts"), "utf8")
    expect(src).toMatch(/assertPaidForFulfillment/)
    expect(src).toMatch(/createOrderFulfillmentWorkflow/)
    expect(src).toMatch(/createOrderShipmentWorkflow/)
    expect(src).not.toMatch(/\.raw\(|update\s+"?order|insert\s+into/i)
  })
})


describe("rep follow-up on canceled orders", () => {
  it("flags only orders that took money", () => {
    expect(hadCapturedMoney({ payment_collections: [{ captured_amount: 25, payments: [] }] })).toBe(true)
    expect(hadCapturedMoney({ payment_collections: [{ captured_amount: 0, payments: [{ captured_at: "2026-01-01" }] }] })).toBe(true)
    expect(hadCapturedMoney({ payment_collections: [{ captured_amount: 0, payments: [{ captured_at: null }] }] })).toBe(false)
    expect(hadCapturedMoney({ payment_collections: [] })).toBe(false)
    expect(hadCapturedMoney({})).toBe(false)
  })
})


describe("Order tools views", () => {
  it("lists only open orders in the chosen state", () => {
    const o = (status: string, fulfillment_status: string) => ({
      status,
      fulfillment_status,
      items: [{ detail: { quantity: 3, fulfilled_quantity: fulfillment_status === "not_fulfilled" ? 0 : fulfillment_status === "partially_fulfilled" ? 1 : 3 } }],
      fulfillments: fulfillment_status === "not_fulfilled" ? [] : [{
        shipped_at: ["shipped", "delivered"].includes(fulfillment_status) ? "2026-01-01" : null,
        canceled_at: null,
      }],
    })
    expect(inView("fulfil", o("pending", "not_fulfilled"))).toBe(true)
    expect(inView("fulfil", o("pending", "partially_fulfilled"))).toBe(true)
    expect(inView("fulfil", o("pending", "shipped"))).toBe(false)
    expect(inView("fulfil", o("pending", "delivered"))).toBe(false)
    expect(inView("fulfil", o("canceled", "not_fulfilled"))).toBe(false)
    expect(inView("ship", o("pending", "fulfilled"))).toBe(true)
    expect(inView("ship", o("pending", "partially_shipped"))).toBe(true)
    expect(inView("ship", o("pending", "not_fulfilled"))).toBe(false)
    expect(inView("open", o("pending", "shipped"))).toBe(true)
    expect(inView("open", o("completed", "delivered"))).toBe(false)
  })
})


describe("loadTesterFilter without the staff module", () => {
  it("rejects instead of returning incomplete exclusions", async () => {
    const scope = {
      resolve: () => {
        throw new Error("not registered")
      },
    }
    await expect(loadTesterFilter(scope as never)).rejects.toThrow("not registered")
  })
})

const imported = { custom_display_id: "1234", metadata: { legacy_order_id: "convex_1", legacy_order_number: "1234" } }

describe("imported history is never listed or acted on", () => {
  it("is recognised by the server-only facts, not by legacy metadata alone", () => {
    expect(isImportedHistory(imported)).toBe(true)
    expect(isImportedHistory({ custom_display_id: null, metadata: { legacy_order_id: "x", legacy_order_number: "1" } })).toBe(false)
    expect(isImportedHistory({ custom_display_id: "9", metadata: { legacy_order_id: "x", legacy_order_number: "1" } })).toBe(false)
  })

  it("the Order tools views skip an open imported order in every view", () => {
    for (const view of ["fulfil", "ship", "open"] as const) {
      expect(inView(view, { status: "pending", fulfillment_status: "not_fulfilled", ...imported })).toBe(false)
    }
    expect(inView("fulfil", { status: "pending", fulfillment_status: "not_fulfilled", items: [{ detail: { quantity: 1, fulfilled_quantity: 0 } }], custom_display_id: null, metadata: {} })).toBe(true)
  })

  const container = (raw: Record<string, unknown>, calls: string[]) =>
    ({
      resolve: (key: string) => {
        if (key === "locking") return { execute: async (_k: string, fn: () => Promise<unknown>) => fn() }
        if (key === "query") return { graph: async () => ({ data: [raw] }) }
        calls.push(`resolve:${key}`)
        return { updateFulfillment: async () => undefined }
      },
    }) as never

  const raw = { id: "order_1", display_id: 7, status: "pending", items: [{ id: "li", quantity: 1, detail: { quantity: 1, fulfilled_quantity: 0 } }], fulfillments: [], ...imported }

  it("fulfilOrder and shipOrder skip it before any guard or workflow runs", async () => {
    const calls: string[] = []
    const f = await fulfilOrder(container(raw, calls), "order_1", "user_1")
    expect(f).toMatchObject({ status: "skipped", message: "Imported history, nothing to do" })
    const s = await shipOrder(container({ ...raw, fulfillments: [{ id: "f1", shipped_at: null, canceled_at: null, items: [], labels: [] }] }, calls), "order_1", "user_1")
    expect(s).toMatchObject({ status: "skipped", message: "Imported history, nothing to do" })
    expect(calls).toEqual([])
  })
})

describe("tracking correction on a shipped fulfillment", () => {
  const shipped = toOrderForActions({
    id: "order_1",
    status: "pending",
    items: [],
    fulfillments: [
      { id: "f1", shipped_at: "2026-10-01T00:00:00Z", canceled_at: null, metadata: null, items: [], labels: [{ id: "lab_1", tracking_number: "OLD1", tracking_url: "", label_url: "" }] },
    ],
  }).fulfillments[0]
  const label = { tracking_number: "1Z999AA10123456784", tracking_url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", label_url: "" }

  it("adds the label next to the old ones and refreshes the customer's tracking view", async () => {
    const update = jest.fn(async () => undefined)
    await correctTracking({ resolve: () => ({ updateFulfillment: update }) } as never, shipped, label, false)
    const [id, input] = update.mock.calls[0] as unknown as [string, { labels: unknown[]; metadata: { tracking: Array<{ number: string }> } }]
    expect(id).toBe("f1")
    expect(input.labels).toEqual([{ id: "lab_1", tracking_number: "OLD1", tracking_url: "https://t.17track.net/en#nums=OLD1", label_url: "" }, { tracking_number: label.tracking_number, tracking_url: label.tracking_url, label_url: "" }])
    expect(input.metadata.tracking.map((t) => t.number)).toContain("1Z999AA10123456784")
  })

  it("replace keeps only the new label", async () => {
    const update = jest.fn(async () => undefined)
    await correctTracking({ resolve: () => ({ updateFulfillment: update }) } as never, shipped, label, true)
    expect((update.mock.calls[0] as unknown as [string, { labels: unknown[] }])[1].labels).toEqual([{ tracking_number: label.tracking_number, tracking_url: label.tracking_url, label_url: "" }])
  })

  it("shipOrder on a shipped fulfillment corrects tracking, never calls the shipment workflow, and needs a number", async () => {
    const update = jest.fn(async () => undefined)
    const raw = { id: "order_1", display_id: 7, status: "pending", items: [], fulfillments: [{ id: "f1", shipped_at: "2026-10-01T00:00:00Z", canceled_at: null, items: [], labels: [] }] }
    const c = {
      resolve: (key: string) =>
        key === "locking" ? { execute: async (_k: string, fn: () => Promise<unknown>) => fn() } : key === "query" ? { graph: async () => ({ data: [raw] }) } : { updateFulfillment: update },
    } as never
    const r = await shipOrder(c, "order_1", "user_1", { fulfillmentId: "f1", tracking: { tracking_number: "1z999aa10123456784" } })
    expect(r.status).toBe("done")
    expect(r.message).toMatch(/not emailed again/)
    expect(update).toHaveBeenCalledTimes(1)
    await expect(shipOrder(c, "order_1", "user_1", { fulfillmentId: "f1" })).rejects.toThrow(/already shipped/)
  })
})
