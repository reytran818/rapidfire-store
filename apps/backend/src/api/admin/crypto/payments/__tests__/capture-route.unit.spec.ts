import { POST } from "../[id]/capture/route"
import { captureOneCryptoPayment } from "../../../../../modules/crypto-payment/lib/capture-container"
import { matchRoute } from "../../../../../lib/staff/route-policy"

jest.mock("../../../../../modules/crypto-payment/lib/capture-container", () => ({ captureOneCryptoPayment: jest.fn() }))

const run = async (outcome: string) => {
  ;(captureOneCryptoPayment as jest.Mock).mockResolvedValue(outcome)
  const res = { json: jest.fn() }
  const promise = POST({ params: { id: "pay_1" }, scope: {} } as never, res as never)
  return { promise, res }
}

describe("POST /admin/crypto/payments/:id/capture (audit F1)", () => {
  it("answers with the outcome when the verified payment was captured, or already was", async () => {
    for (const outcome of ["captured", "already_captured"]) {
      const { promise, res } = await run(outcome)
      await promise
      expect(res.json).toHaveBeenCalledWith({ payment_id: "pay_1", outcome })
    }
  })

  it("refuses a payment the server has not verified (staff cannot mark crypto paid on their word)", async () => {
    const { promise } = await run("not_due")
    await expect(promise).rejects.toThrow(/not verified on-chain/)
  })

  it("asks to retry while another capture holds the lock", async () => {
    const { promise } = await run("locked")
    await expect(promise).rejects.toThrow(/Another capture/)
  })

  it("is a money write: it needs payments.mark_paid", () => {
    expect(matchRoute("POST", "/admin/crypto/payments/pay_1/capture").permission).toBe("payments.mark_paid")
  })
})


it("ignores client amount fields and runs the server-side full-capture path", async () => {
  jest.mocked(captureOneCryptoPayment).mockClear().mockResolvedValue("captured")
  const scope = {}
  const res = { json: jest.fn() }
  await POST({ params: { id: "pay_verified" }, scope, body: { amount: 1, amount_received: 1 } } as never, res as never)
  expect(captureOneCryptoPayment).toHaveBeenCalledWith(scope, "pay_verified")
  expect(res.json).toHaveBeenCalledWith({ payment_id: "pay_verified", outcome: "captured" })
})
