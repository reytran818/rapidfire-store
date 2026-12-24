import { ensureLedgerRow } from "../lib/ledger-row"
import type { LoadedCashApp } from "../lib/load"
import { releaseTxn, reserveTxn } from "../workflows/steps/reserve-cashapp-txn"
import { memoryCashAppLedger } from "./fake-ledger"

// Invented data only.
function loaded(id: string, record: LoadedCashApp["record"] = null): LoadedCashApp {
  return {
    payment: {
      id,
      provider_id: "pp_cashapp_default",
      amount_cents: 5699,
      currency_code: "usd",
      captured_at: null,
      canceled_at: null,
      payment_collection_id: `pc_${id}`,
      payment_session_id: `ps_${id}`,
      reference: "RF-7K2Q",
      captured_by: null,
      capture_count: 0,
    },
    order: {
      id: `order_${id}`,
      display_id: 7,
      status: "pending",
      email: null,
      created_at: "2026-10-10T12:00:00.000Z",
      active_fulfillments: 0,
    },
    record,
  }
}

describe("M3: ledger row is always there", () => {
  it("creates the row when it is missing, keeping the reference the customer saw", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    const { record, created } = await ensureLedgerRow(ledger, loaded("pay_1"))
    expect(created).toBe(true)
    expect(rows).toHaveLength(1)
    expect(record).toMatchObject({
      reference: "RF-7K2Q",
      payment_id: "pay_1",
      payment_session_id: "ps_pay_1",
      order_id: "order_pay_1",
      status: "placed",
      amount_cents: 5699,
    })
    // Found by session the second time.
    expect((await ensureLedgerRow(ledger, loaded("pay_1"))).created).toBe(false)
  })

  it("generates a fresh reference when the shown one belongs to another row", async () => {
    const { ledger } = memoryCashAppLedger()
    await ledger.createCashAppPayments({ reference: "RF-7K2Q", payment_session_id: "ps_other" })
    const { record } = await ensureLedgerRow(ledger, loaded("pay_2"))
    expect(record.reference).not.toBe("RF-7K2Q")
    expect(record.reference).toMatch(/^RF-/)
  })
})

describe("M3: txn id reservation before the capture", () => {
  it("writes the txn id on the row before capturing; compensation releases it", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    const { record, compensation } = await reserveTxn(ledger, { loaded: loaded("pay_1"), cashapp_txn_id: "D1234ABCD" })
    expect(record.cashapp_txn_id).toBe("D1234ABCD")
    expect(rows[0].cashapp_txn_id).toBe("D1234ABCD")
    // capturePaymentWorkflow failed: the workflow engine runs the compensation.
    await releaseTxn(ledger, compensation, async () => ({ captures: [] }))
    expect(rows[0].cashapp_txn_id).toBeNull()
    // The id can now be used for the real payment.
    await expect(reserveTxn(ledger, { loaded: loaded("pay_2"), cashapp_txn_id: "D1234ABCD" })).resolves.toBeTruthy()
  })

  it.each(["full", "partial"])("retains the transaction after %s capture when the later audit fails", async (kind) => {
    const { ledger, rows } = memoryCashAppLedger()
    const first = await reserveTxn(ledger, { loaded: loaded("pay_1"), cashapp_txn_id: "D1234ABCD" })
    // Capture succeeded. The later audit failed, so the engine compensates the reservation.
    const readPayment = async () => ({
      captured_at: kind === "full" ? "2026-10-10T12:00:00Z" : null,
      captures: [{ id: "capt_1" }],
    })
    await releaseTxn(ledger, first.compensation, readPayment)
    expect(rows[0].cashapp_txn_id).toBe("D1234ABCD")
    await expect(reserveTxn(ledger, { loaded: loaded("pay_2"), cashapp_txn_id: "D1234ABCD" }))
      .rejects.toThrow("already used")
  })

  it("retains the reservation when the payment cannot be read during compensation", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    const first = await reserveTxn(ledger, { loaded: loaded("pay_1"), cashapp_txn_id: "D1" })
    await expect(releaseTxn(ledger, first.compensation, async () => { throw new Error("read failed") }))
      .rejects.toThrow("read failed")
    expect(rows[0].cashapp_txn_id).toBe("D1")
  })

  it("refuses a txn id another payment holds, on the unique index, before any money moves", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    await reserveTxn(ledger, { loaded: loaded("pay_1"), cashapp_txn_id: "D1234ABCD" })
    await expect(
      reserveTxn(ledger, { loaded: loaded("pay_2", null), cashapp_txn_id: "D1234ABCD" })
    ).rejects.toThrow(/already used for payment RF-7K2Q/)
    const second = rows.find((r) => r.payment_id === "pay_2")
    expect(second?.cashapp_txn_id ?? null).toBeNull()
  })

  it("re-marking the same payment with the same id is not a conflict, and releases nothing it did not reserve", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    const first = await reserveTxn(ledger, { loaded: loaded("pay_1"), cashapp_txn_id: "D1" })
    const again = await reserveTxn(ledger, { loaded: loaded("pay_1", first.record), cashapp_txn_id: "D1" })
    expect(again.compensation.reserved).toBe(false)
    await releaseTxn(ledger, again.compensation, async () => ({ captures: [] }))
    expect(rows[0].cashapp_txn_id).toBe("D1")
  })

  it("repairs a missing reservation on a captured retry and keeps an existing transfer on later retries", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    const paid = loaded("pay_1")
    paid.payment.captured_at = "2026-10-10T12:00:00Z"
    paid.payment.capture_count = 1
    const first = await reserveTxn(ledger, { loaded: paid, cashapp_txn_id: "D1" })
    expect(rows[0].cashapp_txn_id).toBe("D1")
    const retry = await reserveTxn(ledger, { loaded: { ...paid, record: first.record }, cashapp_txn_id: "D2" })
    expect(retry.record.cashapp_txn_id).toBe("D1")
    expect(retry.compensation.reserved).toBe(false)
    await releaseTxn(ledger, first.compensation, async () => ({ captured_at: paid.payment.captured_at, captures: [] }))
    expect(rows[0].cashapp_txn_id).toBe("D1")
  })

  it("without a txn id it only makes sure the row exists", async () => {
    const { ledger, rows } = memoryCashAppLedger()
    const { compensation } = await reserveTxn(ledger, { loaded: loaded("pay_1"), cashapp_txn_id: null })
    expect(rows).toHaveLength(1)
    expect(compensation.reserved).toBe(false)
  })
})
