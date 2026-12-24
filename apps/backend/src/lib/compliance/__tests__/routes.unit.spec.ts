import { POST as create } from "../../../api/admin/compliance-dates/route"
import { POST as update } from "../../../api/admin/compliance-dates/[id]/route"
import { listDates, MAX_DATES } from "../store"

jest.mock("../../staff/gate", () => ({ annotateAudit: jest.fn() }))

const draft = { kind: "other", title: "Filing deadline", due_date: "2026-11-01" }
const fixture = (active = 0, done = 0) => {
  const rows = [
    ...Array.from({ length: done }, (_, i) => ({ ...draft, id: `done_${i}`, done: true, notes: null, due_date: "2020-01-01" })),
    ...Array.from({ length: active }, (_, i) => ({ ...draft, id: `open_${i}`, done: false, notes: null })),
  ]
  const service = {
    listComplianceDates: jest.fn(async (filter: { done?: boolean; id?: string }, options: { take?: number; skip?: number }) => rows.filter((r) => (filter.done === undefined || r.done === filter.done) && (!filter.id || r.id === filter.id)).slice(options.skip ?? 0, (options.skip ?? 0) + (options.take ?? 1_000))),
    createComplianceDates: jest.fn(async (body) => {
      const r = { id: "new", done: false, ...body }
      rows.push(r)
      return r
    }),
    updateComplianceDates: jest.fn(async (body) => { Object.assign(rows.find((r) => r.id === body.id)!, body) }),
  }
  const tails = new Map<string, Promise<unknown>>()
  const locking = { execute: jest.fn((key: string, job) => {
    const result = (tails.get(key) ?? Promise.resolve()).then(job)
    tails.set(key, result.catch(() => undefined))
    return result
  }) }
  const req = (body: unknown, id = "done_0") => ({ body, params: { id }, auth_context: { actor_id: "staff_test" }, scope: { resolve: (key: string) => key === "locking" ? locking : service } }) as never
  const res = () => {
    const r = { json: jest.fn(), status: jest.fn() }
    r.status.mockReturnValue(r)
    return r as never
  }
  return { rows, service, req, res }
}

describe("deadline capacity and routes", () => {
  it("retiring deadlines frees capacity without deleting history", async () => {
    const f = fixture(0, MAX_DATES)
    await create(f.req(draft), f.res())
    expect(f.service.createComplianceDates).toHaveBeenCalledTimes(1)
    expect(f.rows.filter((r) => r.done)).toHaveLength(MAX_DATES)
  })

  it("refuses a create or reopen at the unfinished limit, with actionable wording", async () => {
    const f = fixture(MAX_DATES, 1)
    await expect(create(f.req(draft), f.res())).rejects.toThrow("Mark an unfinished deadline done")
    await expect(update(f.req({ done: false }), f.res())).rejects.toThrow("Mark an unfinished deadline done")
    expect(f.service.createComplianceDates).not.toHaveBeenCalled()
    expect(f.service.updateComplianceDates).not.toHaveBeenCalled()
  })

  it("serializes creates and reopens competing for the last slot", async () => {
    const f = fixture(MAX_DATES - 1, 1)
    const result = await Promise.allSettled([create(f.req(draft), f.res()), update(f.req({ done: false }), f.res())])
    expect(result.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(f.rows.filter((r) => !r.done)).toHaveLength(MAX_DATES)
  })

  it("keeps all active dates visible when completed history fills the read limit", async () => {
    const f = fixture(2, MAX_DATES + 1)
    const result = await listDates((f.req({}) as { scope: never }).scope, Date.UTC(2026, 9, 18))
    expect(result.dates.filter((r) => !r.done)).toHaveLength(2)
    expect(result.dates.filter((r) => r.done)).toHaveLength(MAX_DATES)
  })

  it("validates before writes and marking done is idempotent at capacity", async () => {
    const f = fixture(MAX_DATES, 0)
    await expect(create(f.req({ ...draft, due_date: "2026-02-30" }), f.res())).rejects.toThrow()
    expect(f.service.createComplianceDates).not.toHaveBeenCalled()
    await update(f.req({ done: true }, "open_0"), f.res())
    const stamp = f.rows.find((r) => r.id === "open_0")
    await update(f.req({ done: true }, "open_0"), f.res())
    expect(f.service.updateComplianceDates).toHaveBeenCalledTimes(1)
    expect(f.service.updateComplianceDates).toHaveBeenCalledWith(expect.objectContaining({ done: true, done_at: expect.any(Date), done_by: "staff_test" }))
    expect(f.rows.find((r) => r.id === "open_0")).toBe(stamp)
    await create(f.req(draft), f.res())
    expect(f.rows.filter((r) => !r.done)).toHaveLength(MAX_DATES)
  })
})
