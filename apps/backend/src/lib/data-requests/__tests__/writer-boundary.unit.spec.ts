import { POST as applyForAffiliate } from "../../../api/store/affiliates/apply/route"
import { AsyncResource } from "node:async_hooks"
import { installErasureWriteGuards, allowErasureWrites } from "../writer-guard"
import { EventEmitter } from "node:events"
import { serialiseCustomerRequest } from "../routes"
import { linkVisitorToCustomer, sqlLinkStore } from "../../visitor-tracking/link"
import { SOURCES } from "../inventory"
import { assertIngestionAllowed, recordKey } from "../erasure-state"
import { suppressionHash } from "../../email/suppression-hash"

function boundary() {
  const suppressions: any[] = []
  const lifecycle = {
    listEmailSuppressions: async (filter: any) => suppressions.filter((row) => (Array.isArray(filter.email) ? filter.email.includes(row.email) : row.email === filter.email)),
  }
  let pending = Promise.resolve()
  const lock = { execute: jest.fn((_keys: any, fn: () => Promise<any>) => {
    const next = pending.then(fn)
    pending = next.catch(() => undefined)
    return next
  }) }
  const staff = { createStaffNotes: jest.fn(async (row) => row) }
  const services: any = { emailLifecycle: lifecycle, locking: lock, staff }
  const scope = { resolve: (key: string) => { if (!services[key]) throw new Error("Module unavailable"); return services[key] } }
  return { scope, staff, suppressions, services, lock }
}

describe("writer boundaries", () => {
  it.each(["customer", "order"])("F5: an admin note waits for erasure and cannot write to an erased %s", async (kind) => {
    const db = boundary()
    installErasureWriteGuards(db.scope, ["staff"])
    const id = kind === "customer" ? "cus_one" : "order_one"
    let release!: () => void
    const erased = db.lock.execute(["data-requests"], async () => {
      await new Promise<void>((resolve) => { release = resolve })
      db.suppressions.push({ email: recordKey(id) })
    })
    await new Promise((resolve) => setImmediate(resolve))
    const writer = db.staff.createStaffNotes({ target_type: kind, target_id: id, body: "Private note" })
    release()
    await erased
    await expect(writer).rejects.toThrow("removed")
  })

  it("F5: a background writer is blocked too; only erasure's own context bypasses the guard", async () => {
    const db = boundary()
    installErasureWriteGuards(db.scope, ["staff"])
    db.suppressions.push({ email: recordKey("order_one") })
    await expect(db.staff.createStaffNotes({ target_id: "order_one" })).rejects.toThrow("removed")
    await allowErasureWrites(() => db.staff.createStaffNotes({ target_id: "order_one" }))
    expect(db.lock.execute).toHaveBeenCalledTimes(1)
  })

  it("F5: an id-only update checks the existing row's links under the lock", async () => {
    const db = boundary()
    db.services.affiliate = {
      listAffiliates: async () => [{ id: "aff_one", customer_id: "cus_one" }],
      updateAffiliates: jest.fn(async (row) => row),
    }
    installErasureWriteGuards(db.scope, ["affiliate"])
    db.suppressions.push({ email: recordKey("cus_one") })
    await expect(db.services.affiliate.updateAffiliates({ id: "aff_one", notes: "Private note" })).rejects.toThrow("removed")
  })

  it("F7: email or legacy import tombstones reject customer and order ingestion before writes", async () => {
    const db = boundary()
    db.suppressions.push({ email: recordKey("legacy_one", "legacy-user") })
    await expect(assertIngestionAllowed(db.scope, { legacy_user_id: "legacy_one", email: "changed@example.com" })).rejects.toThrow("removed")
    await expect(assertIngestionAllowed(db.scope, { legacy_user_id: "legacy_other", email: "new@example.com" })).resolves.toBeUndefined()
  })
})

describe("writer lock lifecycle", () => {
  it("uses one lock for nested service calls but takes a new lock for a delayed callback", async () => {
    const db = boundary()
    let delayed!: () => Promise<any>
    db.services.staff.createStaffNotes = async () => {
      await db.services.staff.createStaffFlags({ target_id: "order_one" })
      delayed = AsyncResource.bind(() => db.services.staff.createStaffFlags({ target_id: "order_one" }))
      return { id: "note_one" }
    }
    db.services.staff.createStaffFlags = async () => ({ id: "flag_one" })
    installErasureWriteGuards(db.scope, ["staff"])
    await db.services.staff.createStaffNotes({ target_id: "order_one" })
    expect(db.lock.execute).toHaveBeenCalledTimes(1)
    await delayed()
    expect(db.lock.execute).toHaveBeenCalledTimes(2)
  })

  it("checks all selected records before a bulk update and handles shared transaction context", async () => {
    const db = boundary()
    const list = jest.fn(async (_filters: any, _config: any) => [{ id: "aff_one", customer_id: "cus_one" }, { id: "aff_two", customer_id: "cus_two" }])
    db.services.affiliate = { listAffiliates: list, updateAffiliates: async (row: any) => row }
    installErasureWriteGuards(db.scope, ["affiliate"])
    db.suppressions.push({ email: recordKey("cus_two") })
    await expect(db.services.affiliate.updateAffiliates({ status: "pending" }, { notes: "Private note" })).rejects.toThrow("removed")
    expect(list.mock.calls[0]).toEqual([{ status: "pending" }, { take: null, withDeleted: true }])
    db.suppressions.length = 0
    await db.services.affiliate.updateAffiliates({ id: "aff_one", notes: "Private note" }, { transactionManager: {} })
    expect(list.mock.calls[1][0]).toEqual({ id: "aff_one" })
  })
})

describe("detached service writes", () => {
  it("F5: retains the shared lock until a child write already started by the handler finishes", async () => {
    const db = boundary()
    let release!: () => void
    db.services.staff.createStaffFlags = async () => {
      await new Promise<void>((resolve) => { release = resolve })
      return { id: "flag_one" }
    }
    db.services.staff.createStaffNotes = async () => {
      void db.services.staff.createStaffFlags({ target_id: "order_one" })
      return { id: "note_one" }
    }
    installErasureWriteGuards(db.scope, ["staff"])
    let finished = false
    const writer = db.services.staff.createStaffNotes({ target_id: "order_one" }).then(() => { finished = true })
    await new Promise((resolve) => setImmediate(resolve))
    const releasedEarly = finished
    release()
    await writer
    expect(releasedEarly).toBe(false)
    expect(db.lock.execute).toHaveBeenCalledTimes(1)
  })
})

describe("public application suppression", () => {
  it("F6/F7: suppresses a new application without disclosing that an address was erased", async () => {
    const db = boundary()
    db.services.affiliate = { getSettings: async () => ({ program_enabled: true, accept_applications: true }), listAffiliates: async () => [], createAffiliates: jest.fn() }
    db.services.emailLifecycle.listEmailSuppressions = async () => [{ id: "supp_one" }]
    const response: any = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() }
    await applyForAffiliate({ scope: db.scope, body: { name: "Sample", email: "requester@example.com", accept_terms: true } } as never, response)
    expect(db.services.affiliate.createAffiliates).not.toHaveBeenCalled()
    expect(response.status).toHaveBeenCalledWith(201)
    expect(response.json).toHaveBeenCalledWith({ received: true })
  })
})


describe("second review writer linkage class", () => {
  it.each([...new Set([...SOURCES.map((source) => source.field).filter((field) => field !== "app_metadata"), "source_review_id", "code_id", "referral_id", "payout_id", "restored_cart_id", "recovered_order_id", "reporter_key", "fulfillment_id", "auth_identity_id", "shipping_address_id", "billing_address_id", "return_id", "claim_id", "exchange_id", "item_id", "shipping_method_id", "credit_line_id", "future_subject_id"])])("R4: rejects an erased relationship through %s", async (field) => {
    const db = boundary()
    db.suppressions.push({ email: recordKey("record_one") })
    await expect(assertIngestionAllowed(db.scope, { [field]: "record_one" })).rejects.toThrow("removed")
  })

  it("R4: a waiting testimonial cannot restore a deleted review's author and quote", async () => {
    const db = boundary()
    db.services.review = { createTestimonials: jest.fn(async (row) => row) }
    installErasureWriteGuards(db.scope, ["review"])
    let release!: () => void
    const erase = db.lock.execute("data-requests", async () => {
      await new Promise<void>((resolve) => { release = resolve })
      db.suppressions.push({ email: recordKey("review_one") })
    })
    await new Promise((resolve) => setImmediate(resolve))
    const writer = db.services.review.createTestimonials({ source_review_id: "review_one", author_name: "Synthetic author", quote: "Synthetic quote" })
    release()
    await erase
    await expect(writer).rejects.toThrow("removed")
  })

  it("R4: rejects nested relation payloads and arrays, including legacy metadata", async () => {
    const db = boundary()
    db.suppressions.push({ email: recordKey("review_one") }, { email: recordKey("legacy_guest", "legacy-order") })
    await expect(assertIngestionAllowed(db.scope, { testimonials: [{ source_review_id: "review_one" }] })).rejects.toThrow("removed")
    await expect(assertIngestionAllowed(db.scope, { metadata: { legacy_order_id: "legacy_guest" } })).rejects.toThrow("removed")
  })
})


it.each(["updateTestimonials", "updateTestimonial"])("R4: %s checks a persisted source on id-only quote updates", async (method) => {
  const db = boundary()
  db.services.review = { listTestimonials: async () => [{ id: "testimonial_one", source_review_id: "review_one" }], [method]: jest.fn(async (row) => row) }
  installErasureWriteGuards(db.scope, ["review"])
  db.suppressions.push({ email: recordKey("review_one") })
  await expect(db.services.review[method]({ id: "testimonial_one", quote: "New private text" })).rejects.toThrow("removed")
})

it("R4: a selector update cannot hide its erased target by supplying a different id in the patch", async () => {
  const db = boundary()
  const rows = [{ id: "aff_erased", customer_id: "cus_erased" }, { id: "aff_safe", customer_id: "cus_safe" }]
  const write = jest.fn()
  db.services.affiliate = { listAffiliates: async (filter: any) => rows.filter((row) => row.id === filter.id), updateAffiliates: write }
  installErasureWriteGuards(db.scope, ["affiliate"])
  db.suppressions.push({ email: recordKey("cus_erased") })
  await expect(db.services.affiliate.updateAffiliates({ id: "aff_erased" }, { id: "aff_safe", notes: "Private text" })).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
})

it.each(["upsertTestimonials", "restoreTestimonials"])("R4: %s cannot bypass the service boundary", async (method) => {
  const db = boundary()
  const write = jest.fn()
  db.services.review = { listTestimonials: async () => [{ id: "testimonial_one", source_review_id: "review_one" }], [method]: write }
  installErasureWriteGuards(db.scope, ["review"])
  db.suppressions.push({ email: recordKey("review_one") }, { email: recordKey("testimonial_one") })
  await expect(db.services.review[method](method.startsWith("restore") ? ["testimonial_one"] : { id: "testimonial_one", quote: "Private text" })).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})

it("R4: scalar and array relation shorthand cannot hide an erased record link", async () => {
  const db = boundary()
  db.suppressions.push({ email: recordKey("account_one") })
  await expect(assertIngestionAllowed(db.scope, { account: "account_one" })).rejects.toThrow("removed")
  await expect(assertIngestionAllowed(db.scope, { future_relation: ["account_one"] })).rejects.toThrow("removed")
})

it("R4: a context-looking patch cannot hide removed links inside customer metadata", async () => {
  const db = boundary()
  const write = jest.fn()
  db.services.customer = { listCustomers: async () => [{ id: "cus_safe", email: "safe@example.com" }], updateCustomers: write }
  installErasureWriteGuards(db.scope, ["customer"])
  db.suppressions.push({ email: recordKey("cus_erased") })
  await expect(db.services.customer.updateCustomers("cus_safe", { manager: {}, metadata: { customer_id: "cus_erased" } })).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})

it("R4: auth provider callbacks cannot bypass generated service guards", async () => {
  const db = boundary()
  const create = jest.fn(async (row) => row)
  const update = jest.fn(async (_entityId, row) => row)
  db.services.auth = { getAuthIdentityProviderService: () => ({ create, update }) }
  installErasureWriteGuards(db.scope, ["auth"])
  db.suppressions.push({ email: suppressionHash("removed@example.com") }, { email: recordKey("cus_erased") })
  const provider = db.services.auth.getAuthIdentityProviderService("emailpass")
  await expect(provider.create({ entity_id: "removed@example.com" })).rejects.toThrow("removed")
  await expect(provider.update("removed@example.com", { user_metadata: { email: "corrected@example.com" } })).rejects.toThrow("removed")
  await expect(provider.create({ entity_id: "safe@example.com", app_metadata: { customer_id: "cus_erased" } })).rejects.toThrow("removed")
  expect(create).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
})

it("R4: verification entities check both their identity link and email entity value", async () => {
  const db = boundary()
  const create = jest.fn(async () => undefined)
  db.services.auth = { createAuthVerifications: create }
  installErasureWriteGuards(db.scope, ["auth"])
  db.suppressions.push({ email: suppressionHash("removed@example.com") }, { email: recordKey("auth_erased") })
  await expect(db.services.auth.createAuthVerifications({ auth_identity_id: "auth_safe", entity_type: "email", entity_id: "removed@example.com" })).rejects.toThrow("removed")
  await expect(db.services.auth.createAuthVerifications({ auth_identity_id: "auth_erased", entity_type: "email", entity_id: "safe@example.com" })).rejects.toThrow("removed")
  expect(create).not.toHaveBeenCalled()
})

it("R4: provider-subject tombstones survive a corrected OAuth contact address", async () => {
  const db = boundary()
  const create = jest.fn(async (row) => row)
  db.services.auth = { getAuthIdentityProviderService: () => ({ create }) }
  installErasureWriteGuards(db.scope, ["auth"])
  db.suppressions.push({ email: recordKey("google:subject_one", "auth-provider") })
  await expect(db.services.auth.getAuthIdentityProviderService("google").create({ entity_id: "subject_one", user_metadata: { email: "corrected@example.com" } })).rejects.toThrow("removed")
  expect(create).not.toHaveBeenCalled()
})

it.each(["createOrderLineItems", "createOrderShippingMethods", "createOrderLineItemTaxLines", "createOrderLineItemAdjustments"])("R4: %s checks the positional child payload as well as its parent", async (method) => {
  const db = boundary()
  const write = jest.fn(async () => undefined)
  db.services.order = { [method]: write }
  installErasureWriteGuards(db.scope, ["order"])
  db.suppressions.push({ email: suppressionHash("removed@example.com") })
  await expect(db.services.order[method]("order_safe", [{ metadata: { email: "removed@example.com" } }])).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})

it.each([
  ["cart", "addLineItems"], ["cart", "addShippingMethods"],
  ["cart", "setLineItemAdjustments"], ["cart", "setShippingMethodAdjustments"],
  ["cart", "setLineItemTaxLines"], ["cart", "setShippingMethodTaxLines"],
  ["order", "setOrderLineItemAdjustments"], ["order", "setOrderShippingMethodAdjustments"],
  ["order", "setOrderLineItemTaxLines"], ["order", "setOrderShippingMethodTaxLines"],
])("R4: %s.%s guards module methods that replace or append children internally", async (module, method) => {
  const db = boundary()
  const write = jest.fn(async () => undefined)
  db.services[module] = { [method]: write }
  installErasureWriteGuards(db.scope, [module])
  db.suppressions.push({ email: recordKey("parent_erased") })
  await expect(db.services[module][method]("parent_erased", [{ metadata: { private_text: "Sample" } }])).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
  expect(db.lock.execute).toHaveBeenCalledWith("data-requests", expect.any(Function), { timeout: 10, expire: 900 })
})

it.each(["registerUsage", "revertUsage"])("guards promotion %s callbacks that write personal attribute counters internally", async (method) => {
  const db = boundary()
  const write = jest.fn(async () => undefined)
  db.services.promotion = { [method]: write }
  installErasureWriteGuards(db.scope, ["promotion"])
  db.suppressions.push({ email: suppressionHash("removed@example.com") })
  await expect(db.services.promotion[method]([], { customer_email: "removed@example.com" })).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})

it("guards promotion attribute values holding a removed email", async () => {
  const db = boundary()
  db.suppressions.push({ email: suppressionHash("removed@example.com") })
  await expect(assertIngestionAllowed(db.scope, { attribute_value: "REMOVED@example.com" })).rejects.toThrow("removed")
})

it.each([
  ["customer", "addCustomerToGroup"], ["customer", "updateCustomerGroups"],
  ["order", "registerOrderChange"], ["order", "addOrderAction"],
  ["order", "confirmOrderChange"], ["order", "declineOrderChange"],
  ["order", "createClaim"], ["order", "createExchange"],
  ["fulfillment", "createReturnFulfillment"],
])("R4: %s.%s checks internal mutation callbacks", async (module, method) => {
  const db = boundary()
  const write = jest.fn(async () => undefined)
  db.services[module] = { [method]: write }
  installErasureWriteGuards(db.scope, [module])
  db.suppressions.push({ email: recordKey("cus_erased") })
  await expect(db.services[module][method]({ customer_id: "cus_erased", metadata: { private_text: "Sample" } })).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})

it.each(["createPromotions", "updatePromotionRules", "addPromotionTargetRules", "addPromotionBuyRules"])("guards nested email eligibility values through %s", async (method) => {
  const db = boundary()
  const write = jest.fn(async () => undefined)
  db.services.promotion = { [method]: write }
  installErasureWriteGuards(db.scope, ["promotion"])
  db.suppressions.push({ email: suppressionHash("removed@example.com") })
  const input = { id: "promo_safe", rules: [{ attribute: "customer.email", values: ["REMOVED@example.com"] }] }
  await expect(db.services.promotion[method](input)).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})

it.each(["startAuthMfa", "verifyAuthMfa", "createAuthMfaChallenge", "generateAuthMfaRecoveryCodes", "requestAuthVerification", "createPasswordResetToken"])("R4: guards auth internal writer %s before it uses a removed identity", async (method) => {
  const db = boundary()
  const write = jest.fn(async () => undefined)
  db.services.auth = { [method]: write }
  installErasureWriteGuards(db.scope, ["auth"])
  db.suppressions.push({ email: recordKey("auth_erased") })
  await expect(db.services.auth[method]({ auth_identity_id: "auth_erased" })).rejects.toThrow("removed")
  expect(write).not.toHaveBeenCalled()
})


it.each(["visitor_id", "vid"])("T2: the actual bare storefront %s payload checks the canonical tombstone", async (field) => {
  const db = boundary()
  const key = "a".repeat(32)
  db.suppressions.push({ email: recordKey(`vis_${key}`) })
  db.services.locking = { execute: async (_keys: unknown, job: () => Promise<unknown>) => job() }
  const response = new EventEmitter()
  const next = jest.fn((_error?: unknown) => { response.emit("finish") })
  await serialiseCustomerRequest({ scope: db.scope, method: "POST", url: "/store/visitor-events/link", body: { [field]: key } } as never, response as never, next)
  expect(next.mock.calls[0]?.[0]).toBeInstanceOf(Error)
})

it("T2: a SQL link writer waits for erasure and cannot revive a canonical visitor", async () => {
  const db = boundary()
  const key = "a".repeat(32)
  const raw = jest.fn(async () => ({ rows: [] }))
  let release!: () => void
  const erase = db.lock.execute("data-requests", async () => {
    await new Promise<void>((resolve) => { release = resolve })
    db.suppressions.push({ email: recordKey(`vis_${key}`) })
  })
  await new Promise((resolve) => setImmediate(resolve))
  const writer = linkVisitorToCustomer(sqlLinkStore({ raw } as never, db.scope), { auth: { actor_type: "customer", actor_id: "cus_other" }, body: { visitor_id: key }, now: new Date("2026-01-01") })
  release()
  await erase
  await expect(writer).rejects.toThrow("removed")
  expect(raw).not.toHaveBeenCalled()
})


it.each(["ensure", "set", "event"])("T2: SQL %s writes enforce visitor tombstones without HTTP middleware", async (kind) => {
  const db = boundary()
  const visitor = `vis_${"b".repeat(32)}`
  const raw = jest.fn(async () => ({ rows: [] }))
  const store = sqlLinkStore({ raw } as never, db.scope)
  db.suppressions.push({ email: recordKey(visitor) })
  const now = new Date("2026-01-01")
  const write = kind === "ensure" ? store.ensureVisitor(visitor, now) : kind === "set" ? store.setCustomerIfUnset(visitor, "cus_other", now) : store.insertEvent({ visitor_id: visitor, type: "login", occurred_at: now })
  await expect(write).rejects.toThrow("removed")
  expect(raw).not.toHaveBeenCalled()
})


it("inventory: module link creation cannot relink a tombstoned customer", async () => {
  const db = boundary()
  db.services.link = { create: jest.fn(async (row) => row) }
  installErasureWriteGuards(db.scope, ["staff"])
  db.suppressions.push({ email: recordKey("cus_one") })
  await expect(db.services.link.create({ customer: { customer_id: "cus_one" }, loyalty: { loyalty_account_id: "account_new" } })).rejects.toThrow("removed")
})

describe("Medusa update calling conventions", () => {
  const calls = [
    { args: ["line_one", { title: "Updated" }], selector: { id: "line_one" } },
    { args: [{ id: "line_one", title: "Updated" }], selector: { id: "line_one" } },
    { args: [[{ id: "line_one", title: "Updated" }]], selector: { id: "line_one" } },
    { args: [{ cart_id: "cart_one" }, { title: "Updated" }], selector: { cart_id: "cart_one" } },
    { args: [[{ selector: { cart_id: "cart_one" }, data: { title: "Updated" } }]], selector: { cart_id: "cart_one" } },
    { args: [{ selector: { cart_id: "cart_one" }, data: { title: "Updated" } }], selector: { cart_id: "cart_one" } },
  ]
  const modules = [["cart", "LineItems"], ["order", "Orders"], ["customer", "Customers"]]
  const conventions = calls.flatMap((call) => [
    { ...call, withContext: false },
    { ...call, args: [...call.args, { transactionManager: {} }], withContext: true },
  ])
  it.each(modules.flatMap(([module, entity]) => conventions.map((call) => ({ ...call, module, entity }))))("$module resolves $selector withContext=$withContext and still refuses erased customers", async ({ args, selector, module, entity }) => {
    const db = boundary()
    const list = jest.fn(async () => [{ id: "line_one", cart_id: "cart_one", customer_id: "cus_one" }])
    const write = jest.fn(async () => undefined)
    db.services[module] = { [`list${entity}`]: list, [`update${entity}`]: write }
    installErasureWriteGuards(db.scope, [module])
    await expect(db.services[module][`update${entity}`](...args)).resolves.toBeUndefined()
    expect(list).toHaveBeenCalledWith(selector, { take: null, withDeleted: true })
    expect(write).toHaveBeenCalledWith(...args)
    db.suppressions.push({ email: recordKey("cus_one") })
    write.mockClear()
    await expect(db.services[module][`update${entity}`](...args)).rejects.toMatchObject({ type: "invalid_data", message: expect.stringContaining("removed") })
    expect(write).not.toHaveBeenCalled()
  })
  it("checks every selector before writing and rejects target reassignment", async () => {
    const db = boundary()
    const write = jest.fn()
    db.services.cart = { listLineItems: async (selector: any) => [{ id: selector.id, customer_id: selector.id === "line_erased" ? "cus_erased" : "cus_safe" }], updateLineItems: write }
    installErasureWriteGuards(db.scope, ["cart"])
    db.suppressions.push({ email: recordKey("cus_erased") })
    await expect(db.services.cart.updateLineItems([{ selector: { id: "line_safe" }, data: { title: "Updated" } }, { selector: { id: "line_erased" }, data: { title: "Updated" } }])).rejects.toThrow("removed")
    await expect(db.services.cart.updateLineItems([{ selector: { id: "line_erased" }, data: { id: "line_safe" } }])).rejects.toThrow()
    expect(write).not.toHaveBeenCalled()
  })
})

it("refuses a selector update of a retained line item belonging to an erased cart", async () => {
  const db = boundary()
  const write = jest.fn()
  db.services.cart = { listLineItems: async () => [{ id: "line_retained", cart_id: "cart_erased" }], updateLineItems: write }
  installErasureWriteGuards(db.scope, ["cart"])
  db.suppressions.push({ email: recordKey("cart_erased") })
  await expect(db.services.cart.updateLineItems([{ selector: { id: "line_retained" }, data: { title: "Restored" } }])).rejects.toMatchObject({ type: "invalid_data", message: expect.stringContaining("removed") })
  expect(write).not.toHaveBeenCalled()
})

it("reports a failed erasure lookup as a server fault, not a client error", async () => {
  const db = boundary()
  db.services.emailLifecycle.listEmailSuppressions = async () => { throw new Error("connection terminated") }
  db.services.cart = { listLineItems: async () => [], updateLineItems: jest.fn() }
  installErasureWriteGuards(db.scope, ["cart"])
  await expect(db.services.cart.updateLineItems("line_one", { title: "Updated" })).rejects.toMatchObject({ type: "unexpected_state", message: expect.stringContaining("try again") })
})

it("directs a shopper with erased account data to start a new cart", async () => {
  const db = boundary()
  db.suppressions.push({ email: recordKey("cus_removed") })
  await expect(assertIngestionAllowed(db.scope, { customer_id: "cus_removed" })).rejects.toThrow(
    "This customer data has been removed. Please start a new cart without the removed account."
  )
})
