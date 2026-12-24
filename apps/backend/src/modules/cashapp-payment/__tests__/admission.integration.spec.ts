import { join } from "node:path"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import type CashAppLedgerModuleService from "../ledger/service"
import CashAppPayment from "../ledger/models/cashapp-payment"
import CashAppPaymentEvent from "../ledger/models/cashapp-payment-event"
import { assertCashAppCheckoutAllowed, emailDigest, OPEN_UNPAID_CAP_MESSAGE, reconcileCashAppAdmissions, releaseCashAppAdmission } from "../lib/abuse"
import type { CashAppLedger } from "../lib/ledger-types"

jest.setTimeout(60000)
const dbName = process.env.DB_TEMP_NAME
if (!dbName?.startsWith("rf_itest_")) throw new Error("A dedicated rf_itest_ database is required")

moduleIntegrationTestRunner<CashAppLedgerModuleService>({
  dbName,
  moduleName: "cashAppLedger",
  resolve: join(__dirname, "../ledger"),
  moduleModels: [CashAppPayment, CashAppPaymentEvent],
  pathToMigrations: join(__dirname, "../ledger/migrations"),
  testSuite: ({ service }) => {
    async function fixture() {
      const ledger = service as unknown as CashAppLedger
      const buyerDigest = emailDigest("buyer@example.com")
      for (const id of ["existing", "first", "second"]) {
        await ledger.createCashAppPayments({
          reference: `RF-${id.toUpperCase()}`, payment_session_id: `ps_${id}`,
          status: id === "existing" ? "placed" : "pending", buyer_email_digest: buyerDigest,
          cashtag: "Example", amount_cents: 100, currency_code: "usd", expires_at: new Date("2030-01-01"),
        })
      }
      const deps = {
        ledger,
        query: { graph: async ({ filters }: { filters?: Record<string, unknown> }) => ({ data: (filters?.payment_session_id as string[]).includes("ps_existing") ? [{
          id: "pay_existing", payment_session_id: "ps_existing", payment_collection: { order: { id: "order_existing", status: "pending" } },
        }] : [] }) },
        payments: { listPayments: async () => [] }, config: { maxOpenUnpaid: 2 },
      }
      const cart = (id: string) => ({
        id: `cart_${id}`, email: "buyer@example.com", payment_collection: {
          payment_sessions: [{ id: `ps_${id}`, provider_id: "pp_cashapp_default", status: "pending" }],
        },
      })
      return { ledger, deps, cart }
    }

    it("commits only one concurrent admission across independent PostgreSQL transactions", async () => {
      const f = await fixture()
      const results = await Promise.allSettled(["first", "second"].map((id) =>
        assertCashAppCheckoutAllowed(f.cart(id), { ...f.deps })
      ))
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message).toBe(OPEN_UNPAID_CAP_MESSAGE)
      const stored = await f.ledger.listCashAppPayments({})
      expect(stored.filter((r) => r.checkout_admission)).toHaveLength(1)
      // A fresh transaction sees the committed slot even though no native order was created.
      const rejected = results[0].status === "rejected" ? "first" : "second"
      await expect(assertCashAppCheckoutAllowed(f.cart(rejected), { ...f.deps }))
        .rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
    })

    it("adopts a replaced session's admission on the same cart through real JSON filters", async () => {
      const f = await fixture()
      await assertCashAppCheckoutAllowed(f.cart("first"), { ...f.deps, admission: {
        cart_id: "cart_first", token: "interrupted", workflow_id: null, transaction_id: null,
      } })
      await assertCashAppCheckoutAllowed({ ...f.cart("second"), id: "cart_first" }, { ...f.deps, admission: {
        cart_id: "cart_first", token: "replacement", workflow_id: null, transaction_id: null,
      } })
      expect((await f.ledger.listCashAppPayments({})).filter((r) => r.checkout_admission?.token === "replacement")).toHaveLength(2)
      await releaseCashAppAdmission(f.deps, ["ps_second"], "interrupted")
      expect((await f.ledger.listCashAppPayments({})).filter((r) => r.checkout_admission)).toHaveLength(2)
      await releaseCashAppAdmission(f.deps, ["ps_second"], "replacement")
      expect((await f.ledger.listCashAppPayments({})).filter((r) => r.checkout_admission)).toEqual([])
    })

    it("the recovery scan clears more than two pages through real JSON and cursor filters", async () => {
      const f = await fixture()
      for (let i = 0; i < 112; i++) await f.ledger.createCashAppPayments({
        reference: `RF-PAGE${i}`, payment_session_id: `ps_page_${i}`, cashtag: "Example", amount_cents: 100,
        currency_code: "usd", expires_at: new Date("2030-01-01"),
        checkout_admission: { cart_id: `cart_page_${i}`, token: `attempt_${i}`, workflow_id: "complete-cart", transaction_id: `tx_${i}` },
      })
      await reconcileCashAppAdmissions({ ...f.deps, workflowState: async () => "reverted" })
      expect((await f.ledger.listCashAppPayments({}, { take: 200 })).filter((r) => r.checkout_admission)).toEqual([])
    })

    it("retains prior active workflows through persisted retry and rollback markers", async () => {
      const f = await fixture()
      for (const attempt of ["first", "retry", "third"]) await assertCashAppCheckoutAllowed(f.cart("first"), {
        ...f.deps, admission: { cart_id: "cart_first", token: attempt, workflow_id: "complete-cart", transaction_id: `tx_${attempt}` },
      })
      const recovering = { ...f.deps, workflowState: async (_workflow: string, transaction: string) => transaction === "tx_first" ? "invoking" : "reverted" }
      await releaseCashAppAdmission(recovering, ["ps_first"], "third")
      await reconcileCashAppAdmissions(recovering)
      const [row] = await f.ledger.listCashAppPayments({ payment_session_id: "ps_first" })
      expect(row.checkout_admission?.previous_attempts).toEqual(expect.arrayContaining([
        { workflow_id: "complete-cart", transaction_id: "tx_first" },
        { workflow_id: "complete-cart", transaction_id: "tx_retry" },
      ]))
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), recovering)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
      await reconcileCashAppAdmissions({ ...f.deps, workflowState: async () => "reverted" })
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), f.deps)).resolves.toBeUndefined()
    })

    it("persists terminal retry evidence through native expiry and adoption by a later retry", async () => {
      const f = await fixture()
      for (const attempt of ["a", "b"]) await assertCashAppCheckoutAllowed(f.cart("first"), {
        ...f.deps, admission: { cart_id: "cart_first", token: attempt, workflow_id: "complete-cart", transaction_id: `tx_${attempt}` },
      })
      const states = new Map<string, string>([["tx_a", "invoking"], ["tx_b", "reverted"]])
      const recovering = { ...f.deps, workflowState: async (_workflow: string, transaction: string) => states.get(transaction) ?? null }
      await releaseCashAppAdmission(recovering, ["ps_first"], "b")
      await reconcileCashAppAdmissions(recovering)
      states.delete("tx_b")
      await assertCashAppCheckoutAllowed(f.cart("first"), { ...recovering, admission: {
        cart_id: "cart_first", token: "c", workflow_id: "complete-cart", transaction_id: "tx_c",
      } })
      // Read the JSON through a fresh transaction, with A still active and C now terminal.
      states.set("tx_c", "reverted")
      await reconcileCashAppAdmissions(recovering)
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), recovering)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
      states.delete("tx_c")
      states.set("tx_a", "reverted")
      await reconcileCashAppAdmissions(recovering)
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), recovering)).resolves.toBeUndefined()
      const [row] = await f.ledger.listCashAppPayments({ payment_session_id: "ps_first" })
      expect(row.checkout_admission).toBeNull()
    })

    it("leaves a shared pool connection available for native reads while other admissions contend", async () => {
      const f = await fixture()
      const pool = (service as any).__container__.manager.getConnection().getKnex().client.pool
      const saved = { max: pool.max, acquireTimeoutMillis: pool.acquireTimeoutMillis }
      pool.max = 2
      pool.acquireTimeoutMillis = 5000
      try {
        for (let i = 0; i < 8; i++) await f.ledger.createCashAppPayments({
          reference: `RF-CONTEND${i}`, payment_session_id: `ps_contend_${i}`, status: "pending", cashtag: "Example",
          amount_cents: 100, currency_code: "usd", expires_at: new Date("2030-01-01"),
        })
        const deps = { ...f.deps, query: { graph: async (args: { filters?: Record<string, unknown> }) => {
          // Native graph/workflow reads use the same shared pool with their own manager.
          await f.ledger.listCashAppPayments({ reference: "RF-EXISTING" })
          return await f.deps.query.graph(args)
        } } }
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
          assertCashAppCheckoutAllowed(f.cart(`contend_${i}`), deps)
        ))
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        expect(results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason.message))
          .toEqual(Array(7).fill(OPEN_UNPAID_CAP_MESSAGE))
      } finally {
        Object.assign(pool, saved)
      }
    })

    it("counts the native unpaid order when authorization commits during terminal reconciliation", async () => {
      const f = await fixture()
      await assertCashAppCheckoutAllowed(f.cart("first"), { ...f.deps, admission: {
        cart_id: "cart_first", token: "first", workflow_id: "complete-cart", transaction_id: "tx_first",
      } })
      const [first] = await f.ledger.listCashAppPayments({ payment_session_id: "ps_first" })
      let nativeOrderExists = false
      const deps = { ...f.deps, workflowState: async () => {
        await f.ledger.updateCashAppPayments({ id: first.id, status: "placed" })
        nativeOrderExists = true
        return "done"
      }, query: { graph: async (args: { filters?: Record<string, unknown> }) => {
        const result = await f.deps.query.graph(args)
        return { data: [...result.data, ...(nativeOrderExists && (args.filters?.payment_session_id as string[]).includes("ps_first") ? [{
          id: "pay_first", payment_session_id: "ps_first", payment_collection: { order: { id: "order_first", status: "pending" } },
        }] : [])] }
      } } }
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), deps)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
    })

    it("rolls back the marker write atomically if admission persistence fails", async () => {
      const f = await fixture()
      await expect(f.ledger.withCashAppAdmissionLock!(async (store) => {
        const [row] = await store.listCashAppPayments({ payment_session_id: "ps_first" })
        await store.updateCashAppPayments({ id: row.id, checkout_admission: { cart_id: "cart_first", token: "rolled_back", workflow_id: null, transaction_id: null } })
        throw new Error("interrupted admission")
      })).rejects.toThrow("interrupted admission")
      const [row] = await f.ledger.listCashAppPayments({ payment_session_id: "ps_first" })
      expect(row.checkout_admission).toBeNull()
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), f.deps)).resolves.toBeUndefined()
    })

    it("releases only the current attempt and clears the real JSON marker on rollback", async () => {
      const f = await fixture()
      const admission = { cart_id: "cart_first", token: "current_attempt", workflow_id: null, transaction_id: null }
      await assertCashAppCheckoutAllowed(f.cart("first"), { ...f.deps, admission })
      await releaseCashAppAdmission(f.deps, ["ps_first"], "earlier_attempt")
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), f.deps)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
      await releaseCashAppAdmission(f.deps, ["ps_first"], admission.token)
      const [row] = await f.ledger.listCashAppPayments({ payment_session_id: "ps_first" })
      expect(row.checkout_admission).toBeNull()
      await expect(assertCashAppCheckoutAllowed(f.cart("second"), f.deps)).resolves.toBeUndefined()
    })
  },
})
