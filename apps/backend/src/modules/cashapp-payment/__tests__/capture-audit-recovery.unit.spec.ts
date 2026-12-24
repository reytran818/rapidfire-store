// Exercise the real audit handler without starting a workflow engine.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, invoke: unknown) => ({ invoke }),
  StepResponse: class { constructor(public output: unknown) {} },
}))

import { recordCashAppAuditStep, type RecordCashAppAuditInput } from "../workflows/steps/record-cashapp-audit"
import { memoryCashAppLedger } from "./fake-ledger"
import type { LoadedCashApp } from "../lib/load"

it("repairs an audit event failure after capture and preserves the first staff attribution on retries", async () => {
  const { ledger, rows, events } = memoryCashAppLedger()
  const record = await ledger.createCashAppPayments({ reference: "RF-7K2Q", cashapp_txn_id: "D1", status: "captured" })
  const input: RecordCashAppAuditInput = {
    loaded: {
      payment: { id: "pay_1", amount_cents: 5699, captured_at: "2026-10-10T12:00:00Z", captured_by: "staff_original" },
      order: { id: "order_1" }, record,
    } as LoadedCashApp,
    action: "marked_paid", actor_type: "staff", actor_id: "staff_original", cashapp_txn_id: "D1", note: "Verified transfer",
  }
  const invoke = (next = input) => (recordCashAppAuditStep as unknown as { invoke: (i: unknown, c: unknown) => Promise<unknown> }).invoke(next, { container: { resolve: () => ledger } })
  const create = ledger.createCashAppPaymentEvents
  ledger.createCashAppPaymentEvents = jest.fn().mockRejectedValueOnce(new Error("audit unavailable")).mockImplementation(create)
  await expect(invoke()).rejects.toThrow("audit unavailable")
  expect(rows[0].captured_by).toBe("staff_original")
  await invoke({ ...input, actor_id: "staff_retry", cashapp_txn_id: null, note: "Retry" })
  await invoke({ ...input, actor_id: "staff_retry", cashapp_txn_id: null, note: "Retry" })
  expect(rows[0]).toMatchObject({ captured_by: "staff_original", cashapp_txn_id: "D1", staff_note: "Verified transfer" })
  expect(events.filter((e) => e.action === "marked_paid")).toHaveLength(1)
  expect(events[0]).toMatchObject({ actor_id: "staff_original", details: { cashapp_txn_id: "D1", note: "Verified transfer" } })
})
