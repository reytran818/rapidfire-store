import { POST } from "../[id]/capture/route"
import { signVerification } from "../../../../../modules/crypto-payment/lib/signature"
import { capturePaymentWorkflow } from "@medusajs/medusa/core-flows"

jest.mock("@medusajs/medusa/core-flows", () => ({ capturePaymentWorkflow: jest.fn() }))
jest.mock("../../../../../modules/crypto-payment/lib/config", () => ({ loadCryptoConfig: () => ({ signingSecret: "capture-test-secret" }) }))

function paymentData() {
  const claim = { session_id: "ps_1", chain: "ethereum", token: "USDC", address: "test-wallet", amount: "750000001", tx_hash: "test-hash" }
  return { ...claim, tx: { hash: claim.tx_hash, status: "confirmed" },
    verification: { signature: signVerification("capture-test-secret", claim), verified_at: "2026-01-01" } }
}

it("runs signed full capture once through the staff route, with no body amount passed to the workflow", async () => {
  const row = { id: "pay_1", provider_id: "pp_crypto_default", amount: "750", data: paymentData(), order_id: "order_1", order_status: "pending", captured_at: null as string | null }
  const locks: string[] = []
  const capture = jest.fn(async () => { row.captured_at = "2026-01-01" })
  jest.mocked(capturePaymentWorkflow).mockReturnValue({ run: capture } as never)
  const scope = { resolve: (key: string) => {
    if (key === "__pg_connection__") return { raw: async () => ({ rows: [row] }) }
    if (key === "locking") return { execute: async (lockKey: string, fn: () => Promise<unknown>) => { locks.push(lockKey); return fn() } }
    // The capture lock resolves the payment's order and re-reads its status before the workflow runs.
    if (key === "query") return { graph: async () => ({ data: [{ id: row.id, captured_at: row.captured_at, payment_collection: { order: { id: row.order_id } } }] }) }
    if (key === "order") return { retrieveOrder: async () => ({ id: row.order_id, status: row.order_status }) }
    return { error: jest.fn(), emit: jest.fn() }
  } }
  const request = { scope, params: { id: "pay_1" }, body: { amount: 1 } }
  const res = { json: jest.fn() }
  await POST(request as never, res as never)
  expect(res.json).toHaveBeenLastCalledWith({ payment_id: "pay_1", outcome: "captured" })
  expect(capture).toHaveBeenCalledWith({ input: { payment_id: "pay_1", captured_by: "crypto-auto-capture" } })
  expect(locks).toContain("order-payment:order_1")
  await POST(request as never, res as never)
  expect(res.json).toHaveBeenLastCalledWith({ payment_id: "pay_1", outcome: "already_captured" })
  expect(capture).toHaveBeenCalledTimes(1)
  row.captured_at = null
  row.data.verification.signature = "invalid"
  await expect(POST(request as never, res as never)).rejects.toThrow(/not verified on-chain/)
  expect(capture).toHaveBeenCalledTimes(1)
})
