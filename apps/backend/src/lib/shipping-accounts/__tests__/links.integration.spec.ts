import { strict as assert } from "node:assert"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { SHIPPING_ACCOUNT_MODULE } from "../../../modules/shipping-account"
import type ShippingAccountModuleService from "../../../modules/shipping-account/service"
import { guardStaffTransactions, withStaffAuthorization } from "../../../modules/staff/authorization"
import { accountView, assignOrder, createAccount, customerView, matchingHealth, mixedView, orderView, pendingLinks, reassignPerson, rehashDigests, repairShippingLinks, searchPeople, updateAccount } from "../service"

// Run with medusa exec against a DISPOSABLE lane database (not Jest): real modules, real module links, real workflows.
//   SHIPPING_ACCOUNTS_MATCH_KEY=<any 32+ characters> npx medusa exec ./src/lib/shipping-accounts/__tests__/links.integration.spec.ts
// It refuses to run when the database already holds customers or orders, seeds synthetic example.test records,
// checks every rule and both directions of the order and customer links, then removes everything it created.
type Graph = { graph(input: unknown): Promise<{ data: Array<Record<string, any>> }> }
type Linker = { create(data: unknown): Promise<unknown>; dismiss(data: unknown): Promise<unknown> }

export default async function shippingAccountLinksIntegration({ container }: ExecArgs) {
  const db = container.resolve<{ raw(sql: string): Promise<{ rows: Array<{ count: number }> }> }>(ContainerRegistrationKeys.PG_CONNECTION)
  for (const table of ["customer", "order"]) {
    const { rows } = await db.raw(`select count(*)::int as count from "${table}"`)
    assert.equal(rows[0].count, 0, `Unexpected records in ${table}; run only on a disposable catalog-only database`)
  }
  const query = container.resolve<Graph>(ContainerRegistrationKeys.QUERY)
  const link = container.resolve<Linker>(ContainerRegistrationKeys.LINK)
  const customers = container.resolve<any>(Modules.CUSTOMER)
  const orders = container.resolve<any>(Modules.ORDER)
  const ship = container.resolve<ShippingAccountModuleService>(SHIPPING_ACCOUNT_MODULE)
  const created = { accounts: [] as string[], customers: [] as string[], orders: [] as string[], users: [] as string[] }
  const results: string[] = []
  const ok = (name: string) => results.push(`ok - ${name}`)
  const rejects = async (fn: () => Promise<unknown>, pattern: RegExp, name: string) => {
    await assert.rejects(fn, (e: Error) => pattern.test(e.message))
    ok(name)
  }

  try {
    // Accounts: title required and unique; secrets refused.
    const a = await createAccount(container, { title: "Test UPS One", carrier: "UPS", reference: "...4821", notes: "Test account" }, null)
    created.accounts.push(a.id)
    const b = await createAccount(container, { title: "Test FedEx Two", carrier: "FedEx" }, null)
    created.accounts.push(b.id)
    assert.equal(a.reference, "4821")
    await rejects(() => createAccount(container, { title: "test ups one", carrier: "UPS" }, null), /already exists/, "duplicate title refused (case-insensitive)")
    await rejects(() => createAccount(container, { title: "Full number", carrier: "UPS", reference: "1Z 999 AA1 0123456784" }, null), /Do not store/, "full account number refused")
    await rejects(() => createAccount(container, { title: "Secret", carrier: "UPS", notes: "password: hunter22" }, null), /Do not store/, "password refused")
    await rejects(() => createAccount(container, { title: "Key", carrier: "UPS", nickname: "sk_live_abcdefgh12345678" }, null), /Do not store/, "API key refused")
    await rejects(() => createAccount(container, { carrier: "UPS" }, null), /title is required/, "title required")

    // Customers and orders (synthetic, example.test only).
    const [c1, guest] = await customers.createCustomers([
      { email: "buyer.one@example.test", first_name: "Test", last_name: "Buyer", has_account: true },
      { email: "guest.one@example.test", first_name: "Test", last_name: "Guest", has_account: false },
    ])
    created.customers.push(c1.id, guest.id)
    const address = (street: string, zip: string, phone: string) => ({ first_name: "Test", last_name: "Person", address_1: street, address_2: "Apt 4", city: "Exampleville", province: "ca", postal_code: zip, country_code: "us", phone })
    const order = async (email: string, customerId: string, addr: ReturnType<typeof address>) => {
      const o = await orders.createOrders({ email, customer_id: customerId, currency_code: "usd", shipping_address: addr, billing_address: addr, items: [] })
      created.orders.push(o.id)
      return o
    }
    const o1 = await order("buyer.one@example.test", c1.id, address("12 Example Street", "90001", "555-010-0001"))

    // New customer: no history, staff pick; default is the active account with the fewest customers.
    let view = await orderView(container, o1.id)
    assert.equal(view.suggestion!.basis, "new")
    assert.ok(view.suggestion!.account && [a.id, b.id].includes(view.suggestion!.account.id))
    await assignOrder(container, { order_id: o1.id, account_id: a.id, actor: null })
    ok("new customer: staff pick, no reason needed")

    // Matching by each key.
    const o2 = await order("other.address@example.test", c1.id, address("99 Other Road", "90002", "555-010-0099"))
    view = await orderView(container, o2.id)
    assert.equal(view.suggestion!.basis, "history")
    assert.equal(view.suggestion!.account?.id, a.id)
    assert.deepEqual(view.suggestion!.matches[0].reasons, ["customer"])
    ok("matched by customer id")
    await assignOrder(container, { order_id: o2.id, account_id: a.id, actor: null })

    const o3 = await order("Buyer.One@Example.test", guest.id, address("1 Elsewhere Ave", "90003", "555-010-0003"))
    view = await orderView(container, o3.id)
    assert.equal(view.suggestion!.account?.id, a.id)
    assert.ok(view.suggestion!.matches.some((m) => m.reasons.includes("email")))
    assert.deepEqual(view.matched_customers, [c1.id])
    ok("guest matched by normalised email; registered customer offered for confirmation")
    await rejects(() => assignOrder(container, { order_id: o3.id, account_id: a.id, confirm_customer_id: guest.id, actor: null }), /does not match/, "confirming an unrelated customer is refused")
    await assignOrder(container, { order_id: o3.id, account_id: a.id, confirm_customer_id: c1.id, actor: null })

    // A fresh guest record, so only the phone key can match.
    const [guest2] = await customers.createCustomers([{ email: "phone.only@example.test", has_account: false }])
    created.customers.push(guest2.id)
    const o4 = await order("phone.only@example.test", guest2.id, address("7 Far Lane", "90004", "(555) 010-0001"))
    view = await orderView(container, o4.id)
    assert.equal(view.suggestion!.account?.id, a.id)
    assert.ok(view.suggestion!.matches.some((m) => m.reasons.includes("phone")))
    ok("guest matched by normalised phone")
    await assignOrder(container, { order_id: o4.id, account_id: a.id, actor: null })

    const [guest3] = await customers.createCustomers([{ email: "address.only@example.test", has_account: false }])
    created.customers.push(guest3.id)
    const o5 = await order("address.only@example.test", guest3.id, { ...address("12 example st", "90001-1234", "555-777-0000"), address_2: "#4" })
    view = await orderView(container, o5.id)
    assert.equal(view.suggestion!.account?.id, a.id)
    assert.ok(view.suggestion!.matches.some((m) => m.reasons.includes("address")))
    ok("guest matched by normalised street + unit + ZIP")

    // Override needs a typed reason and is logged on the row.
    await rejects(() => assignOrder(container, { order_id: o5.id, account_id: b.id, actor: null }), /Type a reason/, "override without a reason refused")
    const over = await assignOrder(container, { order_id: o5.id, account_id: b.id, reason: "Carrier pickup missed today", confirm_customer_id: c1.id, actor: null })
    assert.equal(over.is_override, true)
    assert.equal(over.assignment.reason, "Carrier pickup missed today")
    ok("override with a reason is saved and marked")

    // Mixed detection.
    const mixed = await mixedView(container)
    assert.equal(mixed.people.length, 1)
    assert.ok(mixed.people[0].customer_ids.includes(c1.id))
    const cv = await customerView(container, c1.id)
    assert.equal(cv.mixed, true)
    assert.deepEqual(cv.accounts.map((x) => x.account_id).sort(), [a.id, b.id].sort())
    ok("mixed customer detected and listed")

    // Links resolve both ways.
    let g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id", "shipping_account.title"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, a.id)
    assert.equal(g.data[0].shipping_account?.title, "Test UPS One")
    g = await query.graph({ entity: "customer", fields: ["id", "shipping_accounts.id"], filters: { id: c1.id } })
    assert.deepEqual(g.data[0].shipping_accounts.map((x: { id: string }) => x.id).sort(), [a.id, b.id].sort())
    g = await query.graph({ entity: "shipping_account", fields: ["id", "orders.id", "customers.id"], filters: { id: a.id } })
    assert.deepEqual(g.data[0].orders.map((x: { id: string }) => x.id).sort(), [o1.id, o2.id, o3.id, o4.id].sort())
    assert.deepEqual(g.data[0].customers.map((x: { id: string }) => x.id), [c1.id])
    g = await query.graph({ entity: "customer", fields: ["id", "shipping_accounts.id"], filters: { id: guest2.id } })
    assert.deepEqual(g.data[0].shipping_accounts ?? [], [])
    ok("links: order -> account, customer -> all accounts, account -> orders and customers; unconfirmed guest not linked")

    // Changing an order's account keeps history and moves the order link.
    await assignOrder(container, { order_id: o1.id, account_id: b.id, reason: "Moving to the newer account", actor: null })
    view = await orderView(container, o1.id)
    assert.equal(view.history.length, 2)
    assert.equal(view.current?.account_id, b.id)
    g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, b.id)
    ok("changing an order's account keeps its history; the link points at the new account")

    // Retire flow: retiring lists the customers still on the account; an explicit, logged move clears them.
    const retired = await updateAccount(container, a.id, { status: "retired" }, null)
    assert.equal(retired.to_reassign, 1)
    const detail = await accountView(container, a.id)
    const person = detail.customers.find((p) => p.current_on_this)
    assert.ok(person)
    await rejects(() => reassignPerson(container, { person_id: person!.person_id, to_account_id: b.id, reason: "short", actor: null }), /reason/, "move without a reason refused")
    await rejects(() => reassignPerson(container, { person_id: person!.person_id, to_account_id: a.id, reason: "Retired account clean-up", actor: null }), /retired/, "move to a retired account refused")
    await reassignPerson(container, { person_id: person!.person_id, to_account_id: b.id, reason: "Retired account clean-up", actor: null })
    assert.equal((await accountView(container, a.id)).to_reassign, 0)
    assert.equal((await mixedView(container)).people.length, 0)
    await rejects(() => assignOrder(container, { order_id: o2.id, account_id: a.id, reason: "trying the retired one", actor: null }), /retired/, "retired account cannot take new orders")
    ok("retire flow: listed, moved explicitly, no longer mixed")

    // After the move, the customer's next order suggests the new account.
    const o6 = await order("buyer.one@example.test", c1.id, address("12 Example Street", "90001", "555-010-0001"))
    view = await orderView(container, o6.id)
    assert.equal(view.suggestion!.account?.id, b.id)
    assert.equal(view.suggestion!.mixed, false)
    ok("after reassignment the next order suggests the new account")

    const found = await searchPeople(container, "BUYER.ONE@example.test")
    assert.equal(found.people.length, 1)
    assert.equal(JSON.stringify(found).includes("example.test"), false)
    ok("search by email works and never echoes the address")

    // Review finding 4 against the real database: two first orders of a new customer, assigned at the same moment to
    // two accounts without a reason. The advisory lock serialises them; the second sees the first and is refused.
    const c = await createAccount(container, { title: "Test USPS Three", carrier: "USPS" }, null)
    created.accounts.push(c.id)
    const [c2] = await customers.createCustomers([{ email: "race.buyer@example.test", has_account: true }])
    created.customers.push(c2.id)
    const r1 = await order("race.buyer@example.test", c2.id, address("5 Race Road", "90005", "555-010-0505"))
    const r2 = await order("race.buyer@example.test", c2.id, address("5 Race Road", "90005", "555-010-0505"))
    const race = await Promise.allSettled([
      assignOrder(container, { order_id: r1.id, account_id: b.id, actor: null }),
      assignOrder(container, { order_id: r2.id, account_id: c.id, actor: null }),
    ])
    assert.deepEqual(race.map((x) => x.status).sort(), ["fulfilled", "rejected"])
    assert.match((race.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.message, /Type a reason/)
    ok("concurrent first orders of one customer: one account, the other refused (advisory lock)")

    // Review finding 3 against the real database: the replacement insert fails after the old row was superseded; the
    // transaction rolls the supersede back and the order link is untouched.
    const kept = (await orderView(container, o1.id)).history.length
    const realCreate = ship.createShippingAssignments.bind(ship)
    ;(ship as unknown as Record<string, unknown>).createShippingAssignments = async () => {
      throw new Error("injected insert failure")
    }
    try {
      await rejects(() => assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Injected failure check", actor: null }), /injected insert failure/, "failed insert refused")
    } finally {
      ;(ship as unknown as Record<string, unknown>).createShippingAssignments = realCreate
    }
    view = await orderView(container, o1.id)
    assert.equal(view.current?.account_id, b.id)
    assert.equal(view.history.length, kept)
    g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, b.id)
    ok("a failed replacement insert leaves the previous assignment current (one transaction)")

    // Review shipping-accounts-4 findings 1 and 2 against the real link module: a failing link write keeps the saved
    // assignment, reports needs_repair and leaves the durable marker; repair re-derives the links from the rows.
    assert.equal((await pendingLinks(container)).count, 0)
    const realLinkCreate = link.create.bind(link)
    ;(link as unknown as Record<string, unknown>).create = async () => {
      throw new Error("injected link failure")
    }
    let out: Awaited<ReturnType<typeof assignOrder>>
    try {
      out = await assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Injected link failure", actor: null })
    } finally {
      ;(link as unknown as Record<string, unknown>).create = realLinkCreate
    }
    assert.equal(out.links, "needs_repair")
    view = await orderView(container, o1.id)
    assert.equal(view.current?.account_id, c.id)
    assert.equal(view.links_pending, true)
    assert.deepEqual((await pendingLinks(container)).order_ids, [o1.id])
    ok("a failed link write keeps the saved assignment, reports needs_repair and leaves the marker")
    const repaired = await repairShippingLinks(container)
    assert.equal(repaired.cleared, 1)
    g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, c.id)
    g = await query.graph({ entity: "customer", fields: ["id", "shipping_accounts.id"], filters: { id: c1.id } })
    assert.ok(g.data[0].shipping_accounts.some((x: { id: string }) => x.id === c.id))
    assert.equal((await pendingLinks(container)).count, 0)
    assert.equal((await orderView(container, o1.id)).links_pending, false)
    const again = await repairShippingLinks(container, { order_ids: [o1.id] })
    assert.equal(again.created + again.dismissed, 0)
    ok("repair re-derives order and customer links from the rows, clears the marker and is idempotent")
    // Two overlapping assignments: the links follow the one that is current at the end.
    await Promise.all([
      assignOrder(container, { order_id: o1.id, account_id: b.id, reason: "Overlap check one", actor: null }),
      assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Overlap check two", actor: null }),
    ])
    view = await orderView(container, o1.id)
    g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, view.current?.account_id)
    assert.equal(view.links_pending, false)
    ok("overlapping assignments: the order link follows the current row, no marker left")
    await assignOrder(container, { order_id: o1.id, account_id: b.id, reason: "Back to the newer account", actor: null })

    // Review shipping-accounts-5 finding 1: resubmitting the SAME assignment after a failed link write (unchanged)
    // runs the repair and reports the real state, while the link still fails and once it succeeds.
    ;(link as unknown as Record<string, unknown>).create = async () => {
      throw new Error("injected link failure")
    }
    try {
      out = await assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Retry check", actor: null })
      assert.equal(out.unchanged, false)
      assert.equal(out.links, "needs_repair")
      out = await assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Retry check", actor: null })
      assert.equal(out.unchanged, true)
      assert.equal(out.links, "needs_repair", "an unchanged retry whose repair still fails is not reported ok")
      assert.equal((await orderView(container, o1.id)).links_pending, true)
    } finally {
      ;(link as unknown as Record<string, unknown>).create = realLinkCreate
    }
    out = await assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Retry check", actor: null })
    assert.equal(out.unchanged, true)
    assert.equal(out.links, "ok")
    assert.equal((await orderView(container, o1.id)).links_pending, false)
    g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, c.id)
    ok("an unchanged retry repairs the links and reports needs_repair or ok truthfully")
    await assignOrder(container, { order_id: o1.id, account_id: b.id, reason: "Back to the newer account", actor: null })

    // Lane shipping-accounts-8 (browser proof stall): a staff request runs every native transaction under the
    // staff_owner_guard mutex. Reassigning with an override used to hold the locked repair transaction (and that mutex)
    // while the link module opened its own transactions on other connections, which waited on the same mutex: the
    // request waited on itself until the blocked query was cancelled (about 211 s, links left needing repair).
    // A watchdog cancels any of our backends still waiting on the guard after 8 s, so a regression fails fast.
    guardStaffTransactions()
    const users = container.resolve<any>(Modules.USER)
    const [staffUser] = await users.createUsers([{ email: "staff.proof@example.test", first_name: "Test", last_name: "Staff" }])
    created.users.push(staffUser.id)
    const cancelled: number[] = []
    const watchdog = setTimeout(async () => {
      const { rows } = (await db.raw(`select pid from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()
        and wait_event_type = 'Lock' and query like 'update staff_owner_guard%'`)) as unknown as { rows: Array<{ pid: number }> }
      for (const r of rows) {
        cancelled.push(r.pid)
        await db.raw(`select pg_cancel_backend(${Number(r.pid)})`)
      }
    }, 8000)
    const started = Date.now()
    try {
      out = await withStaffAuthorization({ actorId: staffUser.id, actorType: "user", permissions: [] }, () =>
        assignOrder(container, { order_id: o1.id, account_id: c.id, reason: "Staff request override check", actor: staffUser.id })
      )
    } finally {
      clearTimeout(watchdog)
    }
    const took = Date.now() - started
    assert.deepEqual(cancelled, [], "a staff-authorized reassignment waited on its own staff_owner_guard lock")
    assert.ok(took < 2000, `staff-authorized reassignment took ${took} ms`)
    assert.equal(out.links, "ok")
    g = await query.graph({ entity: "order", fields: ["id", "shipping_account.id"], filters: { id: o1.id } })
    assert.equal(g.data[0].shipping_account?.id, c.id)
    assert.equal((await orderView(container, o1.id)).links_pending, false)
    const staffRepair = await withStaffAuthorization({ actorId: staffUser.id, actorType: "user", permissions: [] }, () => repairShippingLinks(container))
    assert.equal(staffRepair.created + staffRepair.dismissed, 0)
    ok(`staff-authorized override reassignment completes without waiting on itself (${took} ms), links ok`)
    await assignOrder(container, { order_id: o1.id, account_id: b.id, reason: "Back to the newer account", actor: null })

    // Review finding 8: the account the order was moved away from is still listed for the customer.
    const cv2 = await customerView(container, c1.id)
    assert.ok(cv2.accounts.some((x) => x.account_id === a.id))
    ok("customer view lists every account ever used, moved-away ones included")

    // Review finding 2: no key = matching refuses; another key = stored digests ignored until a rehash.
    const realKey = process.env.SHIPPING_ACCOUNTS_MATCH_KEY
    try {
      delete process.env.SHIPPING_ACCOUNTS_MATCH_KEY
      await rejects(() => assignOrder(container, { order_id: o6.id, account_id: b.id, actor: null }), /SHIPPING_ACCOUNTS_MATCH_KEY/, "assigning without a key refused")
      await rejects(() => searchPeople(container, "buyer.one@example.test"), /SHIPPING_ACCOUNTS_MATCH_KEY/, "searching without a key refused")
      assert.equal((await matchingHealth(container)).ready, false)
      process.env.SHIPPING_ACCOUNTS_MATCH_KEY = `${realKey}-rotated`
      const health = await matchingHealth(container)
      assert.ok(health.stale_rows > 0)
      const dry = await rehashDigests(container, { confirm: false })
      assert.equal(dry.written, false)
      assert.equal((await matchingHealth(container)).stale_rows, health.stale_rows)
      const done = await rehashDigests(container, { confirm: true })
      assert.equal(done.stale_rows, health.stale_rows)
      assert.equal((await matchingHealth(container)).stale_rows, 0)
      assert.equal((await searchPeople(container, "phone.only@example.test")).people.length, 1)
      ok("missing key refuses matching; a rotated key needs the rehash, which recomputes from the orders")
    } finally {
      process.env.SHIPPING_ACCOUNTS_MATCH_KEY = realKey
    }

    console.log(results.join("\n"))
    console.log(`[shipping-accounts integration] PASS ${results.length} checks`)
  } finally {
    // Remove everything this run created (links first, then rows).
    const assignments = await ship.listShippingAssignments({ order_id: created.orders }, { take: null, withDeleted: true })
    if (assignments.length) await ship.deleteShippingAssignments(assignments.map((x) => x.id))
    const re = await ship.listShippingReassignments({ to_account_id: created.accounts }, { take: null })
    if (re.length) await ship.deleteShippingReassignments(re.map((x) => x.id))
    for (const orderId of created.orders) for (const accountId of created.accounts) await link.dismiss({ [SHIPPING_ACCOUNT_MODULE]: { shipping_account_id: accountId }, [Modules.ORDER]: { order_id: orderId } }).catch(() => undefined)
    for (const customerId of created.customers) for (const accountId of created.accounts) await link.dismiss({ [Modules.CUSTOMER]: { customer_id: customerId }, [SHIPPING_ACCOUNT_MODULE]: { shipping_account_id: accountId } }).catch(() => undefined)
    if (created.orders.length) await orders.deleteOrders(created.orders)
    if (created.customers.length) await customers.deleteCustomers(created.customers)
    if (created.accounts.length) await ship.deleteShippingAccounts(created.accounts)
    if (created.users.length) await container.resolve<any>(Modules.USER).deleteUsers(created.users)
    for (const table of ["customer", "order", "user", "shipping_account", "shipping_assignment", "shipping_reassignment"]) {
      const { rows } = await db.raw(`select count(*)::int as count from "${table}" where deleted_at is null`)
      console.log(`[shipping-accounts integration] cleanup ${table}=${rows[0].count}`)
    }
  }
}
