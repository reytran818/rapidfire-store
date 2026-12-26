const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const path = require("node:path")
const { Modules, ContainerRegistrationKeys } = require("@medusajs/framework/utils")

// Execute the pipe fixture itself with isolated module services. No DB, process or socket is started.
async function runFixture({ preflight = false, prepare = false, seed = {}, leaveFlag = false, mailOnly = false, completion, guardBypass = false, reserveOnRefusal = false, staleAmount = false, canceledPayment = false } = {}) {
  const rows = new Map([["staff.StaffFlags", [{ id: "baseline-flag" }]]])
  if (preflight || prepare) rows.set("staff.StaffFlags", [])
  for (const [table, value] of Object.entries(seed)) rows.set(table, value)
  const add = (table, row) => rows.set(table, [...(rows.get(table) || []), row])
  const backups = []
  let audit = 10
  let inventory = 20
  const outputs = []
  const files = new Map()
  const deletions = []
  const services = new Map()
  let updatedSessionAmount = null
  let paymentAuthorized = false
  let paymentCanceled = false
  const service = (key) => {
    if (!services.has(key)) services.set(key, new Proxy({}, {
      get: (_, method) => {
        if (method === "retrievePaymentSession") return async () => ({ id: "fixture-session", status: paymentAuthorized ? "authorized" : "pending", amount: updatedSessionAmount ?? 102.99, currency_code: "usd", data: {} })
        if (method === "authorizePaymentSession") return async () => {
          paymentAuthorized = true
          return { id: "fixture-payment", captured_at: null }
        }
        if (method === "cancelPayment") return async () => { paymentCanceled = true }
        if (method === "retrievePayment") return async () => ({ canceled_at: paymentCanceled ? "fixture-canceled" : null })
        if (method === "updatePaymentSession") return async (input) => {
          assert.equal(input.id, "fixture-session")
          updatedSessionAmount = input.amount
          return { amount: input.amount }
        }
        if (method === "getSettings") return async () => ({ program_enabled: false })
        if (method === "register") return async () => {
          add(`${key}.AuthIdentities`, { id: "fixture-identity" })
          return { success: true, authIdentity: { id: "fixture-identity" } }
        }
        if (method === "updateAuthIdentities") return async ({ id, ...change }) => Object.assign(rows.get(`${key}.AuthIdentities`).find((row) => row.id === id), change)
        if (method === "saveSettings" || method.startsWith("update")) return async () => {}
        if (method.startsWith("create")) return async (input) => [input].flat().map((row, index) => {
          const created = { id: `fixture-${method.slice(6)}-${index}`, ...row }
          add(`${key}.${method.slice(6)}`, created)
          return created
        })
        if (method === "listAndCountStaffAuditEntries") return async () => [[], audit]
        if (method === "listAndCountInventoryMovements") return async () => [[], inventory]
        if (method.startsWith("list")) return async (_, config) => {
          if (key === "staff" && method === "listStaffFlags") assert.equal(config.withDeleted, true)
          return rows.get(`${key}.${method.slice(4)}`) || []
        }
        if (method.startsWith("delete")) return async (ids) => {
          const table = `${key}.${method.slice(6)}`
          deletions.push(table)
          if (leaveFlag && table === "staff.StaffFlags") return
          rows.set(table, (rows.get(table) || []).filter((row) => !ids.includes(row.id)))
        }
        throw new Error("Unexpected fixture service method")
      },
    }))
    return services.get(key)
  }
  const lines = async function* () {
    if (preflight || prepare) {
      yield JSON.stringify({ id: 1, method: preflight ? "preflight" : "prepare" })
      return
    }
    if (mailOnly) {
      rows.set(`${Modules.NOTIFICATION}.Notifications`, [{
        id: "fixture-mail", status: "success", template: "order-confirmation", resource_id: "fixture-order",
        data: { text: "Ship to\nfixture-private-marker\nTotal (tax included): $77.99\nStore credit: -$25.00" },
      }])
      yield JSON.stringify({ id: 1, method: "mail", input: { email: "checkout-fixture@example.com", template: "order-confirmation" } })
      return
    }
    yield JSON.stringify({ id: 1, method: "beginTest" })
    if (canceledPayment) {
      rows.set(`${Modules.CART}.Carts`, [{ id: "fixture-cart", email: "checkout-fixture@example.com", completed_at: null }])
      yield JSON.stringify({ id: 2, method: "canceledCashApp", input: { cartId: "fixture-cart" } })
      return
    }
    if (staleAmount) {
      rows.set(`${Modules.CART}.Carts`, [{ id: "fixture-cart", email: "checkout-fixture@example.com", completed_at: null }])
      yield JSON.stringify({ id: 2, method: "stalePaymentAmount", input: { cartId: "fixture-cart" } })
      return
    }
    if (completion) {
      rows.set(`${Modules.CART}.Carts`, [{ id: "fixture-cart", email: "checkout-fixture@example.com", completed_at: null }])
      yield JSON.stringify({ id: 2, method: "refuseCompletion", input: { cartId: "fixture-cart", reason: completion } })
      return
    }
    rows.set(`${Modules.ORDER}.Orders`, [{ id: "fixture-order", status: "completed" }])
    rows.set(`${Modules.CART}.Carts`, [{ id: "fixture-cart" }])
    rows.set(`${Modules.CART}.CreditLines`, [{ id: "fixture-credit" }])
    audit += 3
    inventory += 2
    yield JSON.stringify({ id: 2, method: "cleanup" })
  }
  const refusals = {
    unverified_crypto: "Session: fixture-session was not authorized with the provider.",
    stale_pricing: "The price for this payment method changed. Please choose your payment method again.",
    unavailable_credit: "Store credit is not available right now. Please remove it from your bag and try again.",
    canceled_cashapp: "This Cash App payment was canceled, so the order cannot be placed with it.",
  }
  let workflowCalls = 0
  const flows = {
    completeCartWorkflow: () => ({ run: async ({ input }) => {
      assert.equal(input.id, "fixture-cart")
      workflowCalls += 1
      if (guardBypass) {
        rows.set(`${Modules.ORDER}.Orders`, [{ id: "fixture-order", status: "completed" }])
        return { result: { id: "fixture-order" }, errors: [] }
      }
      if (reserveOnRefusal) rows.set(`${Modules.INVENTORY}.ReservationItems`, [{ id: "unexpected-reservation" }])
      return { result: undefined, errors: [{ error: new Error(`${refusals[completion]} fixture-private-marker`) }] }
    } }),
    cancelOrderWorkflow: () => ({ run: async () => {
      rows.get("staff.StaffFlags").push({ id: "fixture-follow-up", target_id: "fixture-order" })
    } }),
    updateRegionsWorkflow: () => ({ run: async () => {} }),
    createUsersWorkflow: () => ({ run: async ({ input }) => {
      const users = input.users.map((user, index) => ({ id: `fixture-user-${index}`, ...user }))
      for (const user of users) add(`${Modules.USER}.Users`, user)
      return { result: users }
    } }),
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "fixture-server.cjs"), "utf8"), {
    module,
    require: (name) => {
      if (name === "node:fs") return {
        mkdirSync: () => {},
        writeFileSync: (file, value) => files.set(path.basename(file), JSON.parse(value)),
        existsSync: (file) => prepare && file.endsWith("catalog-before.dump"),
      }
      if (name === "node:child_process") return { execFileSync: (...args) => backups.push(args) }
      if (name === "node:readline") return { createInterface: lines }
      if (name === "@medusajs/medusa/core-flows") return flows
      if (name.endsWith("first-order-promotion")) return { syncFirstOrderPromotion: async () => {} }
      if (name.endsWith("deals/catalog")) return { loadStoreContext: async () => ({ region_id: "fixture-region", sales_channel_id: "fixture-channel" }) }
      return require(name)
    },
    process: {
      env: {
        NODE_ENV: "development", DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests_3",
        REDIS_URL: "redis://127.0.0.1:12990/3", ALLOW_TEST_PAYMENT_PROVIDER: "true",
        NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "fixture", CASHAPP_CASHTAG: "e2echeckoutfixture",
        ETHERSCAN_API_KEY: "e2e-not-a-key", CRYPTO_WALLET_POLYGON: "0x000000000000000000000000000000000000dEaD",
      },
      stdout: { write: (line) => outputs.push(JSON.parse(line.slice(8))) },
    },
    setTimeout: (callback) => callback(),
    Error,
  }, { filename: "fixture-server.cjs" })
  let finalError
  try {
    await module.exports({ container: { resolve: (key) => {
      if (key === ContainerRegistrationKeys.LINK) return { delete: async () => [[]] }
      if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }) => ({ data: entity === "cart" ? [{
        id: "fixture-cart", payment_collection: { payment_sessions: [{ id: "fixture-session", provider_id: "pp_cashapp_default" }] },
      }] : entity === "region" ? [{ id: "fixture-region", payment_providers: [] }] : [] }) }
      return service(key)
    } } })
  } catch (error) { finalError = error.message }
  return { outputs, files, rows, deletions, finalError, workflowCalls, updatedSessionAmount, backups }
}

test("paid-order cancellation removes new textual staff flags and preserves the baseline", async () => {
  const result = await runFixture()
  assert.equal(result.outputs[1].result?.cleaned, true)
  assert.deepEqual(result.rows.get("staff.StaffFlags"), [{ id: "baseline-flag" }])
})

test("cleanup refuses success when a new staff flag remains, including soft-deleted IDs", async () => {
  const result = await runFixture({ leaveFlag: true })
  assert.equal(result.outputs[1].result, undefined)
  assert.match(result.outputs[1].error, /failed: cleanup/)
  assert.equal(result.files.has("cleanup-summary.json"), false)
  assert.match(result.finalError, /changed rows in staff.StaffFlags/)
})

test("cleanup discloses retained inventory and audit history without deleting either ledger", async () => {
  const result = await runFixture()
  assert.equal(result.outputs[1].result?.retained_audit_rows, 3)
  assert.equal(result.outputs[1].result?.retained_inventory_rows, 2)
  assert.equal(result.files.get("cleanup-summary.json").retained_inventory_rows, 2)
  assert.equal(result.deletions.some((table) => /InventoryMovements|StaffAuditEntries/.test(table)), false)
})

test("cleanup removes the credit lines of a cart before the cart, as the database demands", async () => {
  const { deletions } = await runFixture()
  const credit = deletions.indexOf(`${Modules.CART}.CreditLines`)
  assert.ok(credit >= 0 && credit < deletions.indexOf(`${Modules.CART}.Carts`))
})

const staff = (accounts, roles = accounts.map((_, index) => [index, "owner"])) => ({
  [`${Modules.USER}.Users`]: accounts.map((email, index) => ({ id: `user-${index}`, email })),
  "staff.StaffRoleAssignments": roles.map(([index, role], row) => ({ id: `role-${row}`, user_id: `user-${index}`, role })),
  [`${Modules.AUTH}.AuthIdentities`]: accounts.map((_, index) => ({ id: `identity-${index}`, app_metadata: { user_id: `user-${index}` } })),
})
const kept = (digit) => `checkout-admin-${digit.repeat(32)}@example.com`

test("a new run accepts the one owner an earlier run had to leave on the copy", async () => {
  const { outputs } = await runFixture({ preflight: true, seed: staff([kept("a")]) })
  assert.equal(outputs[0].result?.backup_created, true)
})

for (const [name, seed, table] of [
  ["a second left-over account", staff([kept("a"), kept("b")]), "AuthIdentities"],
  ["a left-over account without a role", staff([kept("a")], []), "AuthIdentities"],
  ["a left-over account with another role", staff([kept("a")], [[0, "support"]]), "AuthIdentities"],
  ["a left-over account with two roles", staff([kept("a")], [[0, "owner"], [0, "owner"]]), "AuthIdentities"],
  ["a real staff account", staff(["owner@example.com"]), "AuthIdentities"],
  ["the role of a real person next to the kept owner", {
    ...staff([kept("a")]),
    "staff.StaffRoleAssignments": [{ id: "role-0", user_id: "user-0", role: "owner" }, { id: "role-1", user_id: "someone", role: "owner" }],
  }, "StaffRoleAssignments"],
]) test(`a new run refuses ${name}`, async () => {
  const { outputs, backups } = await runFixture({ preflight: true, seed })
  assert.equal(outputs[0].result, undefined)
  assert.match(outputs[0].error, new RegExp(`refuses non-catalog data in [a-z]+\\.${table};`))
  assert.equal(backups.length, 0)
})

test("the first staff account joins the baseline and the journal, so no clean-up takes the last owner", async () => {
  // The stand-in shop has no shipping profile, so the preparation stops after the staff account and is cleaned up again.
  const { outputs, files, rows } = await runFixture({ prepare: true })
  assert.match(outputs[0].error, /failed: prepare/)
  const { baseline } = files.get("cleanup-journal.json")
  assert.deepEqual(baseline[`${Modules.USER}.Users`], ["fixture-user-0"])
  assert.deepEqual(baseline["staff.StaffRoleAssignments"], ["fixture-StaffRoleAssignments-0"])
  assert.deepEqual(baseline[`${Modules.AUTH}.AuthIdentities`], ["fixture-identity"])
  assert.equal(rows.get(`${Modules.USER}.Users`).length, 1)
  assert.deepEqual(rows.get(`${Modules.PRODUCT}.ProductCategories`), [])
})

test("mail RPC exposes monetary fields while private body text stays inside the fixture", async () => {
  const result = await runFixture({ mailOnly: true })
  assert.equal(JSON.stringify(result.outputs).includes("fixture-private-marker"), false)
  assert.equal(result.outputs[0].result[0].money.total_cents, 7799)
  assert.equal(result.outputs[0].result[0].money.store_credit_cents, -2500)
  assert.equal("text" in result.outputs[0].result[0], false)
})

for (const reason of ["unverified_crypto", "stale_pricing", "unavailable_credit", "canceled_cashapp"]) {
  test(`direct completion checks ${reason} and returns no cart body or error text`, async () => {
    const out = await runFixture({ completion: reason })
    assert.equal(out.workflowCalls, 1)
    assert.equal(out.outputs[1].result?.refused, true)
    assert.equal(out.outputs[1].result?.reason_matches, true)
    assert.equal(out.outputs[1].result?.new_orders, 0)
    assert.equal(out.outputs[1].result?.new_reservations, 0)
    assert.equal(out.outputs[1].result?.cart_completed, false)
    assert.equal(out.outputs[1].result?.linked_order, false)
    assert.equal(JSON.stringify(out.outputs).includes("fixture-private-marker"), false)
  })
  test(`a bypassed ${reason} guard fails the refusal result`, async () => {
    const out = await runFixture({ completion: reason, guardBypass: true })
    assert.equal(out.workflowCalls, 1)
    assert.equal(out.outputs[1].result?.refused, false)
    assert.equal(out.outputs[1].result?.new_orders, 1)
  })
}

test("a refusal with an orphan stock reservation cannot pass", async () => {
  const out = await runFixture({ completion: "unverified_crypto", reserveOnRefusal: true })
  assert.equal(out.outputs[1].result?.new_reservations, 1)
})

test("stale session setup changes only the fixture session amount by one cent", async () => {
  const out = await runFixture({ staleAmount: true })
  assert.equal(out.outputs[1].result?.stale_amount, true)
  assert.equal(out.updatedSessionAmount, 103)
})

test("canceled Cash App setup preserves the authorized session and verifies the canceled payment", async () => {
  const out = await runFixture({ canceledPayment: true })
  assert.equal(out.outputs[1].result?.session_authorized, true)
  assert.equal(out.outputs[1].result?.payment_canceled, true)
})

test("fixture backup passes the actual lane URL explicitly and no inherited libpq environment", async () => {
  const result = await runFixture({ preflight: true })
  assert.equal(result.outputs[0].result?.backup_created, true)
  assert.equal(result.backups.length, 1)
  const [command, args, options] = result.backups[0]
  assert.equal(command, "pg_dump")
  assert.equal(args[0], "--dbname")
  assert.equal(new URL(args[1]).hostname, "127.0.0.1")
  assert.equal(new URL(args[1]).pathname, "/rl_e2e_checkout_tests_3")
  assert.equal(Object.keys(options.env).some((key) => /^PG/.test(key)), false)
  assert.equal(options.env.DATABASE_URL, undefined)
})
