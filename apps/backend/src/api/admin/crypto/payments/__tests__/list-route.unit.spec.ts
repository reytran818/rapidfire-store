import { GET } from "../route"
import { listCaptureCandidates } from "../../../../../modules/crypto-payment/lib/capture-container"
import { isCaptureDue } from "../../../../../modules/crypto-payment/lib/capture"
import { toAwaitingCaptureView } from "../../../../../modules/crypto-payment/lib/staff-view"
import { matchRoute } from "../../../../../lib/staff/route-policy"

jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: () => ({}) }))
jest.mock("../../../../../modules/crypto-payment/lib/capture-container", () => ({
  listCaptureCandidates: jest.fn(),
}))
jest.mock("../../../../../modules/crypto-payment/lib/capture", () => ({ isCaptureDue: jest.fn(), sessionIdOf: () => "cps_1" }))

const scope = {
  resolve: (key: string) =>
    key === "query"
      ? { graph: async () => ({ data: [{ id: "order_1", display_id: 12 }, { id: "order_2", display_id: 13 }] }) }
      : { listCryptoSessionStates: async () => [{ chain: "eth", tx_hash: "0xabc" }] },
}
const candidates = [
  { id: "pay_1", order_id: "order_1", order_status: "pending", amount: "40", created_at: "2026-01-01T00:00:00Z", data: {} },
  { id: "pay_2", order_id: "order_2", order_status: "pending", amount: "25", created_at: "2026-01-02T00:00:00Z", data: {} },
]

describe("GET /admin/crypto/payments (audit F1)", () => {
  beforeEach(() => {
    ;(listCaptureCandidates as jest.Mock).mockResolvedValue(candidates)
    ;(isCaptureDue as jest.Mock).mockImplementation((c: { id: string }) => c.id === "pay_1")
  })

  it("lists only verified, uncaptured crypto payments by default (the orders waiting for their capture)", async () => {
    const res = { json: jest.fn() }
    await GET({ query: {}, scope } as never, res as never)
    const body = res.json.mock.calls[0][0]
    expect(body.payments.map((p: { payment_id: string }) => p.payment_id)).toEqual(["pay_1"])
    expect(body.payments[0]).toMatchObject({ display_id: 12, verified: true, chain: "eth", tx_hash: "0xabc", amount: "40" })
  })

  it("status=all also lists transfers the server has not verified", async () => {
    const res = { json: jest.fn() }
    await GET({ query: { status: "all" }, scope } as never, res as never)
    expect(res.json.mock.calls[0][0].payments.map((p: { verified: boolean }) => p.verified)).toEqual([true, false])
  })

  it("finds a verified payment behind more than 500 unverified candidates", async () => {
    const filler = Array.from({ length: 500 }, (_, i) => ({ id: `fill_${i}`, order_id: "order_2", order_status: "pending", amount: "1", created_at: "2026-01-01T00:00:00Z", data: {} }))
    ;(listCaptureCandidates as jest.Mock).mockReset()
    ;(listCaptureCandidates as jest.Mock)
      .mockResolvedValueOnce(filler)
      .mockResolvedValueOnce([candidates[0]])
    const res = { json: jest.fn() }
    await GET({ query: {}, scope } as never, res as never)
    expect(res.json.mock.calls[0][0].payments.map((p: { payment_id: string }) => p.payment_id)).toEqual(["pay_1"])
    expect((listCaptureCandidates as jest.Mock).mock.calls[1][1].offset).toBe(500)
  })

  it("reports truncation when the scan limit is reached before the page is full", async () => {
    const filler = Array.from({ length: 500 }, (_, i) => ({ id: `fill_${i}`, order_id: "order_2", order_status: "pending", amount: "1", created_at: "2026-01-01T00:00:00Z", data: {} }))
    ;(listCaptureCandidates as jest.Mock).mockReset()
    ;(listCaptureCandidates as jest.Mock).mockResolvedValue(filler)
    const res = { json: jest.fn() }
    await GET({ query: {}, scope } as never, res as never)
    expect(res.json.mock.calls[0][0]).toMatchObject({ payments: [], truncated: true })
  })

  it.each(["awaiting_capture", "all"])("marks an exact-limit stop on an unexhausted page as truncated (%s)", async (status) => {
    const firstPage = Array.from({ length: 500 }, (_, i) => ({ ...candidates[1], id: `fill_${i}` }))
    firstPage[0] = candidates[0]
    ;(listCaptureCandidates as jest.Mock).mockReset()
    ;(listCaptureCandidates as jest.Mock).mockResolvedValueOnce(firstPage).mockResolvedValueOnce([candidates[0]])
    const res = { json: jest.fn() }
    await GET({ query: { limit: "1", status }, scope } as never, res as never)
    expect(res.json.mock.calls[0][0]).toMatchObject({ count: 1, truncated: true })
  })

  it("reports a complete exact-limit result only when the candidates are exhausted", async () => {
    ;(listCaptureCandidates as jest.Mock).mockResolvedValueOnce([candidates[0]])
    const res = { json: jest.fn() }
    await GET({ query: { limit: "1" }, scope } as never, res as never)
    expect(res.json.mock.calls[0][0]).toMatchObject({ count: 1, truncated: false })
  })

  it("rejects an unknown status", async () => {
    await expect(GET({ query: { status: "bogus" }, scope } as never, { json: jest.fn() } as never)).rejects.toThrow(/status must be/)
  })

  it("never carries a customer email or session data", () => {
    const view = toAwaitingCaptureView({ ...candidates[0], email: "a@example.com", data: { secret: "x" } } as never, true, {}, new Date())
    expect(JSON.stringify(view)).not.toMatch(/example\.com|secret/)
  })

  it("is readable with payments.view", () => {
    expect(matchRoute("GET", "/admin/crypto/payments").permission).toBe("payments.view")
  })
})
