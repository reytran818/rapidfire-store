import type { CashAppLedger, CashAppPaymentEventRecord, CashAppPaymentRecord } from "../lib/ledger-types"

// In-memory cashAppLedger with the two unique indexes of the real table
// (reference; cashapp_txn_id where not null). Invented data only.
export function memoryCashAppLedger() {
  const rows: CashAppPaymentRecord[] = []
  const events: Partial<CashAppPaymentEventRecord>[] = []
  let seq = 0
  let admissionQueue = Promise.resolve()
  const matches = (row: CashAppPaymentRecord, filters: Record<string, unknown> = {}) =>
    Object.entries(filters).every(([key, value]) =>
      Array.isArray(value)
        ? value.includes((row as Record<string, unknown>)[key])
        : value && typeof value === "object" && "$ne" in value
          ? ((row as Record<string, unknown>)[key] ?? null) !== (value as { $ne: unknown }).$ne
          : value && typeof value === "object" && "$gt" in value
            ? String((row as Record<string, unknown>)[key]) > String((value as { $gt: unknown }).$gt)
            : value && typeof value === "object"
              ? Object.entries(value).every(([nested, expected]) => ((row as Record<string, unknown>)[key] as Record<string, unknown> | null)?.[nested] === expected)
              : (row as Record<string, unknown>)[key] === value
    )
  const assertUnique = (candidate: Partial<CashAppPaymentRecord>, selfId?: string) => {
    for (const other of rows) {
      if (other.id === selfId) {
        continue
      }
      if (candidate.reference && other.reference === candidate.reference) {
        throw new Error('duplicate key value violates unique constraint "IDX_cashapp_payment_reference_unique"')
      }
      if (candidate.cashapp_txn_id && other.cashapp_txn_id === candidate.cashapp_txn_id) {
        throw new Error('duplicate key value violates unique constraint "IDX_cashapp_payment_cashapp_txn_id_unique"')
      }
    }
  }
  const ledger: CashAppLedger = {
    async withCashAppAdmissionLock(work) {
      const previous = admissionQueue
      let unlock!: () => void
      admissionQueue = new Promise<void>((resolve) => { unlock = resolve })
      await previous
      const before = rows.map((row) => ({ ...row }))
      try {
        return await work(ledger)
      } catch (error) {
        rows.splice(0, rows.length, ...before)
        throw error
      } finally {
        unlock()
      }
    },
    async listCashAppPayments(filters, config) {
      const found = rows.filter((r) => matches(r, filters)).reverse()
      if (config?.order?.id === "ASC") found.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      return found.slice(config?.skip ?? 0, (config?.skip ?? 0) + (config?.take ?? found.length)).map((r) => ({ ...r }))
    },
    async createCashAppPayments(data) {
      assertUnique(data)
      const row = {
        id: `capay_${++seq}`,
        reference: "",
        payment_session_id: null,
        payment_collection_id: null,
        payment_id: null,
        order_id: null,
        cashtag: "RapidFireTest",
        amount_cents: 0,
        currency_code: "usd",
        status: "pending",
        expires_at: new Date(),
        placed_at: null,
        customer_reported_name: null,
        customer_reported_at: null,
        customer_report_count: 0,
        report_grace_denied: false,
        buyer_email_digest: null,
        customer_id: null,
        client_ip_digest: null,
        checkout_admission: null,
        captured_at: null,
        captured_by: null,
        capture_id: null,
        cashapp_txn_id: null,
        staff_note: null,
        canceled_at: null,
        canceled_by: null,
        cancel_reason: null,
        ...data,
      } as CashAppPaymentRecord
      rows.push(row)
      return { ...row }
    },
    async updateCashAppPayments(data) {
      const row = rows.find((r) => r.id === data.id)
      if (!row) {
        throw new Error(`no row ${data.id}`)
      }
      assertUnique({ ...data, reference: data.reference }, row.id)
      Object.assign(row, data)
      return { ...row }
    },
    async listCashAppPaymentEvents(filters = {}) {
      return events.filter((event) => Object.entries(filters).every(([key, value]) =>
        (event as Record<string, unknown>)[key] === value
      )) as CashAppPaymentEventRecord[]
    },
    async createCashAppPaymentEvents(data) {
      events.push(...(Array.isArray(data) ? data : [data]))
      return [] as CashAppPaymentEventRecord[]
    },
  }
  return { ledger, rows, events }
}
