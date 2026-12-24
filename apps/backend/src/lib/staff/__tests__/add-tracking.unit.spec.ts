import { addTrackingToShipped, planAddTracking, toOrderForActions } from "../order-actions"
import { handleShipmentCreated } from "../../email/order-emails"

jest.mock("../../email/order-emails", () => ({ handleShipmentCreated: jest.fn(async () => "sent") }))

const order = (fulfillments: Array<Record<string, unknown>>, status = "pending") =>
  toOrderForActions({ id: "order_1", display_id: 5, status, items: [], shipping_methods: [], fulfillments })

const shipped = {
  id: "ful_1", shipped_at: "2026-02-01T00:00:00Z", canceled_at: null, items: [],
  labels: [{ id: "fulla_1", tracking_number: "", tracking_url: "", label_url: "" }],
}

describe("add tracking after an order is marked shipped (audit F3)", () => {
  it("accepts a shipped fulfillment and keeps its other labels", () => {
    const plan = planAddTracking(order([shipped]), "ful_1", { tracking_number: "N1", tracking_url: "https://x.example/n1", label_url: "" })
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.labels.map((l) => l.tracking_number)).toEqual(["N1"])
    }
  })

  it("refuses an open, canceled or unknown fulfillment with a plain reason", () => {
    const label = { tracking_number: "N1", tracking_url: "https://x.example/n1", label_url: "" }
    expect(planAddTracking(order([{ ...shipped, shipped_at: null }]), "ful_1", label)).toMatchObject({ ok: false })
    expect(planAddTracking(order([{ ...shipped, canceled_at: "2026-02-02T00:00:00Z" }]), "ful_1", label)).toMatchObject({ ok: false })
    expect(planAddTracking(order([shipped]), "ful_9", label)).toMatchObject({ ok: false })
  })

  it("does not duplicate a number that is already on the shipment", () => {
    const withNumber = { ...shipped, labels: [{ id: "fulla_1", tracking_number: "N1", tracking_url: "https://x.example/n1", label_url: "" }] }
    const plan = planAddTracking(order([withNumber]), "ful_1", { tracking_number: "N1", tracking_url: "https://x.example/n1", label_url: "" })
    expect(plan).toMatchObject({ ok: true, unchanged: true })
  })

  function container(raw: Record<string, unknown>, update: jest.Mock = jest.fn(async () => ({}))) {
    return {
      update,
      scope: {
        resolve: (key: string) => {
          if (key === "locking") return { execute: async (_k: string, fn: () => Promise<unknown>) => fn() }
          if (key === "query") return { graph: async () => ({ data: [raw] }) }
          if (key === "fulfillment") return { updateFulfillment: update }
          return { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
        },
      },
    }
  }

  const raw = { id: "order_1", display_id: 5, status: "pending", items: [], shipping_methods: [], fulfillments: [shipped] }

  it("stores the label and the customer tracking on the shipped fulfillment, and resends the email only when asked", async () => {
    const c = container(raw)
    const result = await addTrackingToShipped(c.scope as never, "order_1", {
      fulfillmentId: "ful_1",
      tracking: { carrier: "ups", tracking_number: "1z999aa10123456784" },
      resendEmail: true,
    })
    expect(result.status).toBe("done")
    expect(c.update).toHaveBeenCalledTimes(1)
    const [id, input] = c.update.mock.calls[0] as unknown as [string, { labels: Array<{ tracking_number: string }>; metadata: { tracking: unknown[] } }]
    expect(id).toBe("ful_1")
    expect(input.labels[0].tracking_number).toBe("1Z999AA10123456784")
    expect(input.metadata.tracking).toHaveLength(1)
    expect(handleShipmentCreated).toHaveBeenCalledTimes(1)

    ;(handleShipmentCreated as jest.Mock).mockClear()
    await addTrackingToShipped(container(raw).scope as never, "order_1", { fulfillmentId: "ful_1", tracking: { carrier: "ups", tracking_number: "1z999aa10123456784" } })
    expect(handleShipmentCreated).not.toHaveBeenCalled()
  })

  it("does not claim the customer was emailed when nothing was sent", async () => {
    for (const outcome of ["skipped", "failed"]) {
      ;(handleShipmentCreated as jest.Mock).mockResolvedValueOnce(outcome)
      const result = await addTrackingToShipped(container(raw).scope as never, "order_1", {
        fulfillmentId: "ful_1",
        tracking: { carrier: "ups", tracking_number: "1z999aa10123456784" },
        resendEmail: true,
      })
      expect(result.status).toBe("done")
      expect(result.message).toMatch(/No email was sent/)
      expect(result.message).not.toMatch(/was emailed/)
    }
  })

  it.each(["failed", "skipped", "not_requested"])("retries the same number after %s without rewriting labels", async (firstOutcome) => {
    const state = { ...raw, fulfillments: [{ ...shipped }] }
    const update = jest.fn(async (_id: string, input: Record<string, unknown>) => {
      Object.assign(state.fulfillments[0], input)
      return {}
    })
    const c = container(state, update)
    const send = handleShipmentCreated as jest.Mock
    send.mockReset()
    if (firstOutcome !== "not_requested") send.mockResolvedValueOnce(firstOutcome)
    send.mockResolvedValueOnce("sent")
    const options = { fulfillmentId: "ful_1", tracking: { carrier: "ups" as const, tracking_number: "1z999aa10123456784" } }
    await addTrackingToShipped(c.scope as never, "order_1", { ...options, resendEmail: firstOutcome !== "not_requested" })
    const result = await addTrackingToShipped(c.scope as never, "order_1", { ...options, resendEmail: true })
    expect(result.message).toMatch(/customer was emailed/)
    expect(update).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(firstOutcome === "not_requested" ? 1 : 2)
    for (const call of send.mock.calls) expect(call[3]).toEqual({ idempotencySuffix: "1Z999AA10123456784" })
    const repeat = await addTrackingToShipped(c.scope as never, "order_1", options)
    expect(repeat.status).toBe("skipped")
    expect(update).toHaveBeenCalledTimes(1)
    send.mockReset().mockResolvedValue("sent")
  })

  it("requires a tracking number", async () => {
    await expect(
      addTrackingToShipped(container(raw).scope as never, "order_1", { fulfillmentId: "ful_1", tracking: {} })
    ).rejects.toThrow(/tracking number/i)
  })
})
