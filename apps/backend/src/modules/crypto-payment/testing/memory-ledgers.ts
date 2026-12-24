// In-memory stand-ins for the cryptoLedger tables, enforcing the same unique
// indexes. Shared by the crypto unit tests. Kept outside __tests__ so the
// integration:modules test glob does not run it as an (empty) suite.
import { MedusaError } from "@medusajs/framework/utils"
import type { ReservationDeps } from "../workflows/steps/reserve-crypto-tx"
import type { QuoteSlotLedger, QuoteSlotRow } from "../lib/slots"
import type { SessionStateLedger, SessionStateRow } from "../lib/state"

const matches = (row: Record<string, unknown>, filter: Record<string, unknown>) =>
  Object.entries(filter).every(([key, value]) => {
    const actual = row[key]
    if (Array.isArray(value)) {
      return value.includes(actual)
    }
    if (value && typeof value === "object" && "$gte" in value) {
      const bound = Date.parse(String((value as { $gte: unknown }).$gte))
      const time = actual instanceof Date ? actual.getTime() : Date.parse(String(actual))
      return Number.isFinite(time) && time >= bound
    }
    return actual === value
  })

export function memorySlots() {
  const rows: QuoteSlotRow[] = []
  let seq = 0
  const ledger: QuoteSlotLedger = {
    listCryptoQuoteSlots: async (filter) =>
      rows.filter((r) => matches(r as unknown as Record<string, unknown>, filter)),
    createCryptoQuoteSlots: async (data) => {
      if (
        rows.some(
          (r) =>
            r.chain === data.chain &&
            r.token === data.token &&
            r.address === data.address &&
            r.amount === data.amount
        )
      ) {
        throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "duplicate key value violates unique constraint")
      }
      const row = { id: `cqs_${++seq}`, ...data } as QuoteSlotRow
      rows.push(row)
      return row
    },
    updateCryptoQuoteSlots: async (data) => {
      Object.assign(rows.find((r) => r.id === data.id)!, data)
    },
    deleteCryptoQuoteSlots: async (ids) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) {
        rows.splice(
          rows.findIndex((r) => r.id === id),
          1
        )
      }
    },
  }
  return { rows, ledger }
}

export type UsedTxRow = {
  id: string
  chain: string
  tx_hash: string
  payment_session_id: string
  token: string
  address: string
  expected_amount: string
  received_amount: string | null
  status: "pending" | "confirmed"
}

export function memoryUsedTx(sessionExists: (id: string) => boolean) {
  const rows: UsedTxRow[] = []
  let seq = 0
  const deps: ReservationDeps = {
    ledger: {
      listCryptoUsedTxes: async (filter) =>
        rows.filter((r) => matches(r as unknown as Record<string, unknown>, filter)),
      createCryptoUsedTxes: async (data) => {
        // Mirrors the unique (chain, tx_hash) index.
        if (rows.some((r) => r.chain === data.chain && r.tx_hash === data.tx_hash)) {
          throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "duplicate key value violates unique constraint")
        }
        const row = { id: `ctx_${++seq}`, ...data } as UsedTxRow
        rows.push(row)
        return row
      },
      updateCryptoUsedTxes: async (data) => {
        const row = rows.find((r) => r.id === data.id)
        Object.assign(row!, data)
        return row
      },
      deleteCryptoUsedTxes: async (ids) => {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          rows.splice(
            rows.findIndex((r) => r.id === id),
            1
          )
        }
      },
    },
    sessionExists: async (id) => sessionExists(id),
  }
  return { rows, deps }
}

export function memoryStates() {
  const rows: SessionStateRow[] = []
  let seq = 0
  const writes: Array<{ id: string; patch: Record<string, unknown> }> = []
  const ledger: SessionStateLedger = {
    listCryptoSessionStates: async (filter) =>
      rows.filter((r) => matches(r as unknown as Record<string, unknown>, filter)),
    createCryptoSessionStates: async (data) => {
      if (rows.some((r) => r.payment_session_id === data.payment_session_id)) {
        throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "duplicate key value violates unique constraint")
      }
      const row = {
        id: `css_${String(++seq).padStart(4, "0")}`,
        payment_collection_id: null,
        cart_id: null,
        chain: null,
        tx_hash: null,
        amount: null,
        status: "idle",
        submitted_hashes: null,
        first_submitted_at: null,
        verified_at: null,
        completion_attempts: 0,
        last_error: null,
        flagged_at: null,
        orphaned_at: null,
        orphan: null,
        ...data,
      } as SessionStateRow
      rows.push(row)
      writes.push({ id: row.id, patch: data })
      return row
    },
    updateCryptoSessionStates: async (data) => {
      const row = rows.find((r) => r.id === data.id)
      if (!row) {
        throw new MedusaError(MedusaError.Types.NOT_FOUND, `no state row ${String(data.id)}`)
      }
      Object.assign(row, data)
      writes.push({ id: row.id, patch: data })
    },
  }
  const byId = (sessionId: string) => rows.find((r) => r.payment_session_id === sessionId)
  return { rows, ledger, writes, byId }
}
