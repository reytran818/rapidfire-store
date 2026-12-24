import { GET, POST } from "../route"
import { createMedusaContainer, ContainerRegistrationKeys } from "@medusajs/framework/utils"

const notes: any[] = []
function matches(row: any, filters: any): boolean {
  return Object.entries(filters).every(([key, value]: [string, any]) => {
    if (key === "$or") return value.some((filter: any) => matches(row, filter))
    if (key === "$and") return value.every((filter: any) => matches(row, filter))
    if (value && typeof value === "object") {
      if ("$ne" in value) return row[key] !== value.$ne
      if ("$in" in value) return value.$in.includes(row[key])
      if ("$nin" in value) return !value.$nin.includes(row[key])
    }
    return row[key] === value
  })
}
const service = {
  listStaffNotes: jest.fn(async (filters: any, options: any) => notes.filter(n => matches(n, filters)).slice(options.skip ?? 0, (options.skip ?? 0) + options.take)),
  listAndCountStaffNotes: jest.fn(async (filters: any, options: any) => {
    const rows = notes.filter(n => matches(n, filters))
    return [rows.slice(options.skip ?? 0, (options.skip ?? 0) + options.take), rows.length]
  }),
  createStaffNotes: jest.fn(async (input: any) => {
    const row = { ...input, id: `stfnote_${notes.length}`, created_at: "2026-01-01" }
    notes.push(row)
    return row
  }),
  updateStaffNotes: jest.fn(async (input: any) => Object.assign(notes.find(n => n.id === input.id), input)),
}
jest.mock("../../../../../lib/staff/users", () => ({ usersById: async () => new Map(), displayName: () => "Staff" }))
const graph = jest.fn(async () => ({ data: [{ id: "order_test", currency_code: "usd", total: 42 }] }))
jest.mock("../../../../../lib/staff/role-lookup", () => ({ roleOf: async (_scope: unknown, actor: string) => actor === "user_owner" ? "owner" : "support" }))
function req(body: unknown = {}, query: unknown = {}, actor = "user_test") {
  const scope = createMedusaContainer()
  scope.register("staff", { resolve: () => service } as never)
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph }) } as never)
  return { body, query, scope, auth_context: { actor_id: actor, actor_type: "user" } } as never
}
const response = () => { const res = { locals: {}, json: jest.fn(), status: jest.fn() }; res.status.mockReturnValue(res); return res }
beforeEach(() => { notes.length = 0; jest.clearAllMocks() })

it("stores a structured refund draft without moving money, and lists it without a target", async () => {
  const res = response()
  await POST(req({ target_type: "order", target_id: "order_test", kind: "proposal", proposal: { type: "refund", amount_cents: 1234, currency_code: "usd", reason: "Review missing item" } }), res as never)
  expect(notes[0]).toMatchObject({ kind: "proposal", target_id: "order_test", author_id: "user_test" })
  const queue = response()
  await GET(req({}, { kind: "proposal", open: "1", limit: "1", offset: "0" }), queue as never)
  expect(queue.json).toHaveBeenCalledWith(expect.objectContaining({ count: 1, limit: 1, offset: 0, notes: [expect.objectContaining({ kind: "proposal", status: "open", proposal: { type: "refund", amount_cents: 1234, currency_code: "usd", reason: "Review missing item" } })] }))
})

it("queues claim resend requests without sending, including customer targets", async () => {
  await POST(req({ target_type: "customer", target_id: "cus_test", kind: "proposal", proposal: { type: "claim_resend", reason: "Expired claim link" } }), response() as never)
  const queue = response()
  await GET(req({}, { kind: "proposal", open: "1" }), queue as never)
  expect(queue.json.mock.calls[0][0].notes[0]).toMatchObject({ target_type: "customer", target_id: "cus_test", proposal: { type: "claim_resend", reason: "Expired claim link" }, status: "open" })
})

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid proposal cents %s", async amount_cents => {
  await expect(POST(req({ target_type: "order", target_id: "order_test", kind: "proposal", proposal: { type: "credit", amount_cents, currency_code: "usd", reason: "Review" } }), response() as never)).rejects.toMatchObject({ type: "invalid_data" })
  expect(notes).toHaveLength(0)
})

it("refuses a money proposal against a customer or a different order currency", async () => {
  for (const target_type of ["customer", "order"]) {
    await expect(POST(req({ target_type, target_id: "order_test", kind: "proposal", proposal: { type: "refund", amount_cents: 500, currency_code: "eur", reason: "Review" } }), response() as never)).rejects.toMatchObject({ type: "invalid_data" })
  }
})

it("closes queue state without changing the draft or implying money was returned", async () => {
  await POST(req({ target_type: "order", target_id: "order_test", kind: "proposal", proposal: { type: "credit", amount_cents: 500, currency_code: "usd", reason: "Review" } }), response() as never)
  const original = notes[0].body
  await POST(req({ action: "close_proposal", id: notes[0].id }), response() as never)
  expect(notes[0]).toMatchObject({ body: original, kind: "proposal_closed" })
  await POST(req({ action: "close_proposal", id: notes[0].id }), response() as never)
  expect(service.updateStaffNotes).toHaveBeenCalledTimes(1)
  const queue = response()
  await GET(req({}, { kind: "proposal", open: "1" }), queue as never)
  expect(queue.json.mock.calls[0][0]).toMatchObject({ count: 0, notes: [] })
})

it("lets support review its earlier structured proposals on the original target", async () => {
  await POST(req({ target_type: "order", target_id: "order_test", kind: "proposal", proposal: { type: "refund", amount_cents: 1234, currency_code: "usd", reason: "Review missing item" } }), response() as never)
  const res = response()
  await GET(req({}, { target_type: "order", target_id: "order_test" }), res as never)
  expect(res.json.mock.calls[0][0].notes[0]).toMatchObject({ kind: "proposal", status: "open", body: "Proposal only: refund 12.34 USD. Review missing item", proposal: { amount_cents: 1234, reason: "Review missing item" } })
})

it("pages and counts open proposals across targets while retaining closed history", async () => {
  for (const target_id of ["order_first", "order_second", "order_third"]) {
    await POST(req({ target_type: "order", target_id, kind: "proposal", proposal: { type: "owner_follow_up", reason: "Review separately" } }), response() as never)
  }
  await POST(req({ action: "close_proposal", id: notes[0].id }), response() as never)
  const queue = response()
  await GET(req({}, { kind: "proposal", open: "1", limit: "1", offset: "1" }), queue as never)
  expect(queue.json.mock.calls[0][0]).toMatchObject({ count: 2, limit: 1, offset: 1, notes: [expect.objectContaining({ target_id: "order_third", status: "open" })] })
  const history = response()
  await GET(req({}, { kind: "proposal" }), history as never)
  expect(history.json.mock.calls[0][0]).toMatchObject({ count: 3, notes: expect.arrayContaining([expect.objectContaining({ target_id: "order_first", status: "closed" })]) })
})

it.each(["proposal", "proposal_closed"])("hides staff A's %s from support B in queues and target reads while sharing manual notes", async kind => {
  await POST(req({ target_type: "order", target_id: "order_test", kind: "proposal", proposal: { type: "refund", amount_cents: 1234, currency_code: "usd", reason: "Private review" } }), response() as never)
  notes[0].kind = kind
  await POST(req({ target_type: "order", target_id: "order_test", body: "Shared context" }), response() as never)
  await POST(req({ target_type: "order", target_id: "order_test", kind: "proposal", proposal: { type: "owner_follow_up", reason: "B review" } }, {}, "user_support_b"), response() as never)
  for (const query of [{ kind: "proposal" }, { kind: "proposal", open: "1", limit: "1" }]) {
    const res = response()
    await GET(req({}, query, "user_support_b"), res as never)
    expect(res.json.mock.calls[0][0]).toMatchObject({ count: 1, notes: [expect.objectContaining({ proposal: expect.objectContaining({ reason: "B review" }) })] })
  }
  const target = response()
  await GET(req({}, { target_type: "order", target_id: "order_test" }, "user_support_b"), target as never)
  expect(target.json.mock.calls[0][0].notes).toHaveLength(2)
  expect(target.json.mock.calls[0][0].notes.map((n: any) => n.id)).toEqual(expect.arrayContaining([notes[1].id, notes[2].id]))
  for (const actor of ["user_test", "user_owner"]) {
    const res = response()
    await GET(req({}, { target_type: "order", target_id: "order_test" }, actor), res as never)
    expect(res.json.mock.calls[0][0].notes.map((n: any) => n.id)).toContain(notes[0].id)
  }
  const owner = response()
  await GET(req({}, { kind: "proposal" }, "user_owner"), owner as never)
  expect(owner.json.mock.calls[0][0]).toMatchObject({ count: 2 })
})
