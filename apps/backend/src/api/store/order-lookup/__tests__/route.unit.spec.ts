import { POST } from "../route"
import { normaliseOrderNumber, orderStage } from "../lookup"

const one = { detail: { quantity: 1, shipped_quantity: 0, delivered_quantity: 0 } }
const captured = [{ payments: [{ provider_id: "pp_cashapp_default", amount: 20, captured_at: "2026-12-25T10:00:00Z" }] }]
const open = [{ payments: [{ provider_id: "pp_cashapp_default", amount: 20, captured_at: null }] }]
/** The same payment after refunds of these amounts. */
const back = (...amounts: number[]) => [{ payments: [{ ...captured[0].payments[0], captures: [{ amount: 20 }], refunds: amounts.map((amount) => ({ amount })) }] }]
const tracking = [{ number: "1Z999AA10123456784", url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", carrier: "ups", raw: "staff" }]

const own = {
  id: "order_secret", display_id: 1042, custom_display_id: null, email: "Ana@example.com", status: "pending",
  created_at: "2026-12-25T09:00:00Z", metadata: { note: "secret" }, is_draft_order: false,
  shipping_address: { address_1: "12 Oak St" }, total: 20, items: [one], fulfillments: [], payment_collections: open,
}
const old = {
  ...own, id: "order_old", display_id: 7, custom_display_id: "00MQ-LCYB-0A", email: "bo@example.com", status: "completed",
  metadata: { legacy_order_id: "x", legacy_order_number: "00MQ-LCYB-0A" }, payment_collections: [],
}
const draft = { ...own, id: "order_draft", display_id: 1050, is_draft_order: true }

/** The two questions the route asks, answered as the database would. */
const graph = jest.fn(async ({ fields, filters: { $or = [{}], ...all } }: { fields: string[]; filters: Record<string, any> }) => {
  const fits = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries({ ...all, ...where }).every(([key, value]) => row[key] === value)
  const rows = [own, old, draft].filter((row) => $or.some((where: Record<string, unknown>) => fits(row, where)))
  return { data: rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => fields.some((field) => field.split(".")[0] === key)))) }
})
const raw = jest.fn(async () => ({ rows: [{ total: "20" }] }))
const scope = { resolve: (key: string) => (key === "query" ? { graph } : { raw }) }

let caller = 0
/** Without an address of its own, every question comes from another network. */
const ask = async (body: unknown, ip = `2001:db8:0:${(++caller).toString(16)}::1`) => {
  const res = {
    statusCode: 200, headers: {} as Record<string, string>, body: undefined as any,
    setHeader(name: string, value: string) { this.headers[name] = value },
    status(code: number) { this.statusCode = code; return this },
    json(value: unknown) { this.body = value; return this },
  }
  await POST({ body, scope, headers: { "x-real-ip": ip } } as never, res as never)
  return res
}

beforeAll(() => { delete process.env.REDIS_URL })
beforeEach(() => { graph.mockClear(); Object.assign(own, { status: "pending", items: [one], fulfillments: [], payment_collections: open }) })

describe("POST /store/order-lookup", () => {
  it("says where the order is, and nothing that opens it or tells who ordered what", async () => {
    Object.assign(own, { payment_collections: captured, items: [{ detail: { quantity: 1, shipped_quantity: 1 } }], fulfillments: [{ shipped_at: "2026-12-25T12:00:00Z", metadata: { tracking } }] })
    const res = await ask({ order_number: " #1042 ", email: " ana@EXAMPLE.com " })
    expect(res.statusCode).toBe(200)
    expect(res.headers["Cache-Control"]).toBe("no-store")
    expect(res.body).toEqual({
      order: { number: "1042", placed_at: own.created_at, stage: "shipped", tracking: [{ number: tracking[0].number, url: tracking[0].url, carrier: "ups" }] },
    })
    expect(JSON.stringify(res.body)).not.toMatch(/order_secret|Oak|secret|example\.com/)
  })

  it("says that the money went back, and asks the database for what that takes", async () => {
    Object.assign(own, { payment_collections: back(20) })
    expect((await ask({ order_number: "1042", email: "ana@example.com" })).body.order).toMatchObject({ number: "1042", stage: "refunded" })
    expect(graph.mock.calls[1][0].fields).toEqual(expect.arrayContaining(["captures", "refunds"].flatMap((rows) => [`payment_collections.payments.${rows}.amount`, `payment_collections.payments.${rows}.raw_amount`])))
  })

  it("does not find a draft: staff are still writing it", async () => {
    expect((await ask({ order_number: "1050", email: "ana@example.com" })).statusCode).toBe(404)
  })

  it("gives a wrong number and a wrong email the same answer, after the same question", async () => {
    const number = await ask({ order_number: "1043", email: "ana@example.com" })
    const email = await ask({ order_number: "1042", email: "eve@example.com" })
    expect([number.statusCode, email.statusCode]).toEqual([404, 404])
    expect(number.body).toEqual(email.body)
    expect(graph).toHaveBeenCalledTimes(2)
  })

  it("knows an order of the previous shop by either of its numbers and claims no delivery for it", async () => {
    for (const order_number of ["00mq-lcyb-0a", "7"]) {
      expect((await ask({ order_number, email: "bo@example.com" })).body.order).toMatchObject({ number: "00MQ-LCYB-0A", stage: "past" })
    }
  })

  it("never asks the database for a number that its column cannot hold", async () => {
    expect((await ask({ order_number: "99999999999", email: "ana@example.com" })).statusCode).toBe(404)
    expect(JSON.stringify(graph.mock.calls[0])).not.toContain("display_id\":9")
  })

  it.each([
    [{ order_number: "", email: "ana@example.com" }, /order number/],
    [{ order_number: "10 42", email: "ana@example.com" }, /order number/],
    [{ order_number: "%", email: "ana@example.com" }, /order number/],
    [{ order_number: "1042", email: "ana" }, /email/],
    [{ order_number: 1042, email: "ana@example.com" }, /order_number/],
    [{ order_number: "1042", email: "ana@example.com", id: "order_secret" }, /id/],
  ])("refuses %j before it looks anything up", async (body, message) => {
    await expect(ask(body)).rejects.toThrow(message)
    expect(graph).not.toHaveBeenCalled()
  })
})

describe("the budgets of POST /store/order-lookup", () => {
  const MINUTE = 60_000
  const DAY = 24 * 60 * MINUTE
  const right = { order_number: "1042", email: "ana@example.com" }
  const wrong = (n: number) => ({ ...right, order_number: String(5000 + n) })
  const wait = (ms: number) => jest.setSystemTime(Date.now() + ms)

  let clock = Date.now()
  /** Two days after the test before, so every budget is whole again. */
  beforeEach(() => { jest.useFakeTimers({ now: (clock += 2 * DAY) }) })
  afterEach(() => { jest.useRealTimers() })

  /** What `count` questions in a row were answered, with `pause` after each. */
  const run = async (count: number, question: (n: number) => [unknown, string?], pause = 0) => {
    const codes: number[] = []
    for (let n = 0; n < count; n++) {
      codes.push((await ask(...question(n))).statusCode)
      wait(pause)
    }
    return codes
  }
  const times = (count: number, code: number) => Array<number>(count).fill(code)

  it.each([
    ["one address", () => "198.51.100.1"],
    ["one IPv6 customer with many addresses", (n: number) => `2001:db8:1:1::${n + 1}`],
    ["everybody whose address is not known", () => "10.0.0.7"],
  ])("give %s twenty questions in a quarter of an hour", async (_, from) => {
    expect(await run(21, (n) => [right, from(n)])).toEqual([...times(20, 200), 429])
    expect((await ask(right, "2001:db8:1:2::1")).statusCode).toBe(200)
    wait(15 * MINUTE)
    expect((await ask(right, from(0))).statusCode).toBe(200)
  })

  it.each([
    ["an email, number after number, from one network", 20, (n: number): [unknown, string?] => [wrong(n), "198.51.100.2"], MINUTE],
    ["an email, number after number, from many networks", 60, (n: number): [unknown, string?] => [wrong(n)], 0],
    ["a number, email after email, whatever zeros stand before it", 60, (n: number): [unknown, string?] => [{ order_number: `${"0".repeat(n % 7)}1042`, email: `guess${n}@example.com` }], 0],
  ])("stop somebody who tries %s", async (_, budget, question, pause) => {
    expect(await run(budget + 1, question, pause)).toEqual([...times(budget, 404), 429])
  })

  it("count wrong pairs only: nobody runs out by looking at an order of their own", async () => {
    expect(await run(70, () => [right, "198.51.100.3"], MINUTE)).toEqual(times(70, 200))
  })

  it("do not let one network lock out the owner of an email, however long it tries", async () => {
    await run(200, (n) => [wrong(n), "198.51.100.4"], MINUTE)
    expect((await ask(right)).statusCode).toBe(200)
  })

  it("take nothing for a question that another budget refused", async () => {
    await run(60, (n) => [wrong(n)])
    wait(60 * MINUTE)
    expect(await run(25, () => [right, "198.51.100.5"], MINUTE)).toEqual(times(25, 429))
    // A day after the first wrong pair the email is open again, and its owner has not used up anything.
    wait(23 * 60 * MINUTE)
    expect((await ask(right, "198.51.100.5")).statusCode).toBe(200)
  })

  it("take nothing for a question the database could not answer", async () => {
    for (let n = 0; n < 61; n++) {
      graph.mockRejectedValueOnce(new Error("no database"))
      await expect(ask(right)).rejects.toThrow("no database")
    }
    expect((await ask(right)).statusCode).toBe(200)
  })
})

describe("orderStage", () => {
  const shipped = (count: number, delivered = 0) => ({ detail: { quantity: 2, shipped_quantity: count, delivered_quantity: delivered } })
  const parcel = { shipped_at: "2026-12-25T12:00:00Z" }
  it.each([
    ["canceled", { status: "canceled", fulfillments: [parcel] }, true],
    ["past", old, false],
    ["unpaid", { items: [one] }, false],
    ["preparing", { items: [one] }, true],
    // Packed, and still in the house.
    ["preparing", { items: [one], fulfillments: [{ shipped_at: null }] }, true],
    ["preparing", { items: [one], fulfillments: [{ ...parcel, canceled_at: "2026-12-25T13:00:00Z" }] }, true],
    ["partly_shipped", { items: [shipped(1)], fulfillments: [parcel] }, true],
    // Nothing more comes for money that went back. What is on its way, or was delivered, still is.
    ["refunded", { items: [one], payment_collections: back(5, 15) }, true],
    ["refunded", { items: [shipped(1)], fulfillments: [parcel], payment_collections: back(20) }, true],
    ["shipped", { items: [shipped(2)], fulfillments: [parcel], payment_collections: back(20) }, true],
    ["preparing", { items: [one], payment_collections: back(5) }, true],
    ["preparing", { items: [one], payment_collections: [{ payments: [...back(20)[0].payments, ...back()[0].payments] }] }, true],
    // Free of charge in the end. The payment of before was given up, so there was no money that could go back.
    ["preparing", { items: [one], payment_collections: [{ payments: [{ ...open[0].payments[0], canceled_at: "2026-12-25T11:00:00Z" }] }] }, true],
    // Another payment of it is still open.
    ["unpaid", { items: [one], payment_collections: [...back(20), ...open] }, false],
    ["shipped", { items: [shipped(2)], fulfillments: [parcel] }, true],
    ["shipped", { items: [shipped(2, 1)], fulfillments: [{ ...parcel, delivered_at: "2026-12-26T12:00:00Z" }, parcel] }, true],
    ["delivered", { items: [shipped(2, 2)], fulfillments: [{ ...parcel, delivered_at: "2026-12-26T12:00:00Z" }] }, true],
  ])("%s", (stage, order, paid) => {
    expect(orderStage(order as never, paid)).toBe(stage)
  })
})

it("reads a number the way people type it", () => {
  expect(["1042", "#1042", " # 1042 ", "001042", "0", "00mq-lcyb-0a"].map(normaliseOrderNumber)).toEqual(["1042", "1042", "1042", "1042", "0", "00MQ-LCYB-0A"])
  expect(["", "#", "-1", "10 42", "a'b", "x".repeat(33)].map(normaliseOrderNumber)).toEqual(Array(6).fill(null))
})
