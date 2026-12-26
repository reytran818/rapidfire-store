import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { closeMainTransfer } from "@octopay/medusa"
import { assertHandOverEnded, endHandOver, ORDERED_ALREADY, paidAtMainStore, STILL_OPEN, wentToMainStore } from "../hand-over"

// A cart that went to the main store must not be ordered or paid here while it is paid there, or can still be.

jest.mock("@octopay/medusa", () => ({ closeMainTransfer: jest.fn() }))
const close = closeMainTransfer as unknown as jest.Mock

let paid: unknown
let rows: Array<{ id: string; state: string; facts: { transfer_id: string } }>
const warn = jest.fn()
const bridge = {
  options: { role: "sub-brand" },
  findRecord: jest.fn(async (_namespace: string, _key: string) => paid),
  records: jest.fn(async (_namespace: string, _where: { cartId: string }) => rows),
  transition: jest.fn(async (_id: string, _from: string[], _to: string): Promise<unknown> => ({})),
  prepareRecord: jest.fn(async (_namespace: string, _key: string, _facts: unknown, _state: string): Promise<unknown> => ({})),
}
const container = (services: Record<string, unknown> = { octocartBridge: bridge }) => ({
  resolve: (key: string) => {
    if (key === ContainerRegistrationKeys.LOGGER) return { warn }
    if (key in services) return services[key]
    throw new Error(`Could not resolve '${key}'.`)
  },
}) as never
const row = (state: string, id = "1") => ({ id: `row_${id}`, state, facts: { transfer_id: `transfer_${id}` } })

beforeEach(() => {
  paid = null
  rows = []
  close.mockReset().mockResolvedValue({ state: "closed" })
  warn.mockClear()
  bridge.findRecord.mockClear()
  bridge.records.mockClear()
  bridge.transition.mockClear()
  bridge.prepareRecord.mockClear()
})

describe("before an order or another payment here", () => {
  it.each([
    ["the plugin is off", container({})],
    ["this store is not joined as a sub-store", container({ octocartBridge: { ...bridge, options: { role: "merchant" } } })],
  ])("asks nothing when %s", async (_name, scope) => {
    paid = { id: "paid" }
    await expect(endHandOver(scope, "cart_1")).resolves.toBeUndefined()
    expect(bridge.records).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it("asks the main store nothing about a cart that never left, or whose pages are all closed", async () => {
    await expect(endHandOver(container(), "cart_1")).resolves.toBeUndefined()
    rows = [row("closed"), row("refused", "2")]
    await expect(endHandOver(container(), "cart_1")).resolves.toBeUndefined()
    expect(bridge.findRecord).toHaveBeenCalledWith("forward_checkout_paid", "cart_1")
    expect(bridge.records).toHaveBeenCalledWith("forward_checkout", { cartId: "cart_1" })
    expect(close).not.toHaveBeenCalled()
  })

  it("refuses a cart that was paid there", async () => {
    paid = { id: "paid" }
    await expect(endHandOver(container(), "cart_1")).rejects.toThrow(ORDERED_ALREADY)
    expect(close).not.toHaveBeenCalled()
  })

  it("has every page closed that may still be open, then goes on", async () => {
    rows = [row("quoted", "1"), row("closed", "2"), row("sent", "3")]
    await expect(endHandOver(container(), "cart_1")).resolves.toBeUndefined()
    expect(close.mock.calls).toEqual([[bridge, "transfer_1"], [bridge, "transfer_3"]])
    // Written down the way the plugin does it, so that nobody has to ask again and the reminders go on.
    expect(bridge.transition.mock.calls).toEqual([["row_1", ["quoted", "sent"], "closed"], ["row_3", ["quoted", "sent"], "closed"]])
    expect(warn).not.toHaveBeenCalled()
  })

  it("goes on when that cannot be written down: the page is closed all the same", async () => {
    rows = [row("sent")]
    bridge.transition.mockRejectedValueOnce(new Error("Durable operation state conflicts; reconcile retained receipts"))
    await expect(endHandOver(container(), "cart_1")).resolves.toBeUndefined()
  })

  it.each([
    ["the order was made there meanwhile", { state: "placed" }, ORDERED_ALREADY, ""],
    ["a payment runs there", { state: "open", reason: "settling" }, STILL_OPEN, "open, settling"],
    ["the main store does not know the page", { state: "unknown" }, STILL_OPEN, "unknown"],
    ["it gives an answer of a later release", { state: "something" }, STILL_OPEN, "something"],
  ])("refuses when %s, and the log says why somebody has to wait", async (_name, answer, message, reason) => {
    rows = [row("sent")]
    close.mockResolvedValue(answer)
    await expect(endHandOver(container(), "cart_1")).rejects.toThrow(message)
    expect(warn.mock.calls).toEqual(reason ? [[`CART WAITS FOR THE MAIN STORE cart_1: ${reason}`]] : [])
    expect(bridge.transition).not.toHaveBeenCalled()
    expect(bridge.prepareRecord).toHaveBeenCalledTimes(message === ORDERED_ALREADY ? 1 : 0)
  })

  // Reminders, "Buy again" and the restored cart ask only the records. Without this one the cart would look unpaid to them.
  it("writes down that the cart is paid the way the plugin does it, and refuses all the same when that fails", async () => {
    rows = [row("closed", "1"), row("sent", "2")]
    close.mockResolvedValue({ state: "placed" })
    await expect(endHandOver(container(), "cart_1")).rejects.toThrow(ORDERED_ALREADY)
    expect(bridge.prepareRecord.mock.calls).toEqual([["forward_checkout_paid", "cart_1", { cart_id: "cart_1", transfer_id: "transfer_2" }, "placed"]])
    bridge.prepareRecord.mockRejectedValueOnce(new Error("Durable operation key conflicts with immutable payload"))
    await expect(endHandOver(container(), "cart_1")).rejects.toThrow(ORDERED_ALREADY)
  })

  it.each([
    ["busy", Object.assign(new Error("busy"), { code: "busy" }), "no answer, busy"],
    ["out of reach", new Error("socket hang up"), "no answer"],
  ])("refuses when the main store is %s: silence is no proof", async (_name, error, reason) => {
    rows = [row("sent")]
    close.mockRejectedValue(error)
    await expect(endHandOver(container(), "cart_1")).rejects.toThrow(STILL_OPEN)
    expect(warn).toHaveBeenCalledWith(`CART WAITS FOR THE MAIN STORE cart_1: ${reason}`)
    expect(bridge.transition).not.toHaveBeenCalled()
  })

  it("refuses when one of two pages stays open", async () => {
    rows = [row("sent", "1"), row("sent", "2")]
    close.mockResolvedValueOnce({ state: "closed" }).mockResolvedValueOnce({ state: "open" })
    await expect(endHandOver(container(), "cart_1")).rejects.toThrow(STILL_OPEN)
  })
})

describe("at completion", () => {
  const cart = (...sessions: Array<{ provider_id: string; status: string; data?: Record<string, unknown> }>) => ({ id: "cart_1", completed_at: null, payment_collection: { payment_sessions: sessions } })

  it.each([
    ["nothing is paid here", cart()],
    ["Cash App is only promised", cart({ provider_id: "pp_cashapp_default", status: "authorized" })],
    ["a crypto payment here was never sent", cart({ provider_id: "pp_crypto_default", status: "pending", data: {} })],
  ])("refuses a cart that was paid there while %s", async (_name, unpaid) => {
    paid = { id: "paid" }
    await expect(assertHandOverEnded(container(), unpaid)).rejects.toThrow(ORDERED_ALREADY)
    expect(warn).not.toHaveBeenCalled()
  })

  it("never refuses money that has moved here: the order is made and the log names the cart", async () => {
    paid = { id: "paid" }
    await expect(assertHandOverEnded(container(), cart({ provider_id: "pp_crypto_default", status: "pending", data: { tx: "0xabc" } }))).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(`PAID CART IS ALSO AT THE MAIN STORE cart_1: ${ORDERED_ALREADY}`)
  })

  it("does not ask again for a cart that is an order already", async () => {
    paid = { id: "paid" }
    await expect(assertHandOverEnded(container(), { ...cart(), completed_at: "2026-12-26" })).resolves.toBeUndefined()
    expect(bridge.findRecord).not.toHaveBeenCalled()
  })
})

describe("wentToMainStore and paidAtMainStore", () => {
  it.each([
    ["paid there", { id: "paid" }, [row("sent")], true, true],
    ["on its way", null, [row("sent")], true, false],
    ["back again", null, [row("closed")], false, false],
    ["never gone", null, [], false, false],
  ])("know a cart that is %s, and ask nobody", async (_name, mark, records, went, isPaid) => {
    paid = mark
    rows = records
    expect(await wentToMainStore(container(), "cart_1")).toBe(went)
    expect(await paidAtMainStore(container(), "cart_1")).toBe(isPaid)
    expect(close).not.toHaveBeenCalled()
  })

  it("know nothing while this store is no sub-store", async () => {
    paid = { id: "paid" }
    expect(await paidAtMainStore(container({}), "cart_1")).toBe(false)
  })
})

describe("the installed plugin", () => {
  const source = (file: string) => readFileSync(join(dirname(require.resolve("@octopay/medusa/package.json")), ".medusa/server/src", file), "utf8")

  it("still writes the records this file reads, and still offers to close a page", () => {
    const forward = source("lib/forward-checkout.js")
    expect(forward).toContain("exports.FORWARD_CHECKOUT_NS = 'forward_checkout'")
    expect(forward).toContain("exports.FORWARD_PAID_NS = 'forward_checkout_paid'")
    expect(forward).toContain("const live = (r) => r.state === 'quoted' || r.state === 'sent'")
    expect(forward).toContain("bridge.transition(row.id, ['quoted', 'sent'], 'closed')")
    expect(forward).toContain("bridge.prepareRecord(exports.FORWARD_PAID_NS, String(row.facts.cart_id), { cart_id: row.facts.cart_id, transfer_id: row.facts.transfer_id }, 'placed')")
    expect(source("index.js")).toContain('Object.defineProperty(exports, "closeMainTransfer"')
    expect(source("lib/subbrand-link.js")).toContain("['placed', 'open', 'closed', 'unknown'].includes(body.state)")
  })
})
