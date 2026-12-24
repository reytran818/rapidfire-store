import { GET } from "../route"
import { listAwaitingCashApp } from "../../../../../modules/cashapp-payment/lib/views"
import { loadCashAppConfig } from "../../../../../modules/cashapp-payment/lib/config"

jest.mock("../../../../../modules/cashapp-payment/lib/views", () => ({
  ...jest.requireActual("../../../../../modules/cashapp-payment/lib/views"),
  listAwaitingCashApp: jest.fn(),
}))
jest.mock("../../../../../modules/cashapp-payment/lib/config", () => ({ loadCashAppConfig: jest.fn() }))

const rows = Array.from({ length: 120 }, (_, i) => ({ payment_id: `pay_${i}`, email: `buyer${i}@example.com` }))

const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

describe("GET /admin/cashapp/payments", () => {
  beforeEach(() => {
    ;(listAwaitingCashApp as jest.Mock).mockResolvedValue(rows)
    ;(loadCashAppConfig as jest.Mock).mockReturnValue({ cashtag: "rapidfire", autoCancelHours: 48, reportedGraceHours: 24, problems: [] })
  })

  it("returns one page with the total count", async () => {
    const res = response()
    await GET({ query: { limit: "50", offset: "100" }, scope: {} } as never, res as never)
    const body = res.json.mock.calls[0][0]
    expect(body.count).toBe(120)
    expect(body.limit).toBe(50)
    expect(body.offset).toBe(100)
    expect(body.payments.map((p: { payment_id: string }) => p.payment_id)).toEqual(
      rows.slice(100).map((p) => p.payment_id)
    )
  })

  it("defaults to 50 rows per page, capped at 200", async () => {
    const res = response()
    await GET({ query: {}, scope: {} } as never, res as never)
    expect(res.json.mock.calls[0][0].payments).toHaveLength(50)
    const big = response()
    await GET({ query: { limit: "1000" }, scope: {} } as never, big as never)
    expect(big.json.mock.calls[0][0].payments).toHaveLength(120)
    expect(big.json.mock.calls[0][0].limit).toBe(200)
  })

  it("keeps the config block", async () => {
    const res = response()
    await GET({ query: {}, scope: {} } as never, res as never)
    expect(res.json.mock.calls[0][0].config).toMatchObject({ cashtag: "rapidfire", auto_cancel_hours: 48 })
    expect(listAwaitingCashApp).toHaveBeenCalled()
  })

  it("masks the buyer address for a caller who cannot see customer details (audit F7)", async () => {
    const res = response()
    await GET({ query: {}, scope: {} } as never, res as never)
    const first = res.json.mock.calls[0][0].payments[0]
    expect(first.email).not.toBe("buyer0@example.com")
    expect(first.email).toMatch(/@/)
  })
})
