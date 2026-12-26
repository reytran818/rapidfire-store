const fs = require("node:fs")
const path = require("node:path")
const readline = require("node:readline")
const { randomBytes, randomUUID } = require("node:crypto")
const { execFileSync } = require("node:child_process")
const { nativeDatabaseOptions } = require("./database.cjs")
const { Modules, ContainerRegistrationKeys } = require("@medusajs/framework/utils")
const flows = require("@medusajs/medusa/core-flows")
const { artifacts, checkEnvironment, nonCatalogTable, mailView, configuredTaxProfile, cents } = require("./safety.cjs")
const { createdIds } = require("./cleanup.cjs")

// A pipe-only Medusa exec script. It adds no HTTP route or application test bypass.
module.exports = async function fixtureServer({ container }) {
  const fixtureEnv = { ...process.env }
  if (fixtureEnv.CASHAPP_CASHTAG !== "e2echeckoutfixture" || fixtureEnv.ETHERSCAN_API_KEY !== "e2e-not-a-key" ||
      fixtureEnv.CRYPTO_WALLET_POLYGON !== "0x000000000000000000000000000000000000dEaD") {
    throw new Error("E2E fixture process needs the runner's nonfunctional recipients")
  }
  delete fixtureEnv.CASHAPP_CASHTAG
  delete fixtureEnv.ETHERSCAN_API_KEY
  delete fixtureEnv.CRYPTO_WALLET_POLYGON
  checkEnvironment(fixtureEnv)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const service = (key) => container.resolve(key)
  const definitions = [
    [Modules.INVENTORY, "ReservationItems", "reservation_item_id"],
    ["loyalty", "LoyaltyHolds"],
    ["loyalty", "LoyaltyEarnings"],
    ["loyalty", "LoyaltyLedgerEntries"],
    ["loyalty", "LoyaltyAccounts", "loyalty_account_id"],
    ["cashAppLedger", "CashAppPaymentEvents"],
    ["cashAppLedger", "CashAppPayments"],
    ["cryptoLedger", "CryptoUsedTxes"],
    ["cryptoLedger", "CryptoSessionStates"],
    ["cryptoLedger", "CryptoQuoteSlots"],
    ["emailLifecycle", "AbandonedCarts"],
    ["emailLifecycle", "EmailPreferences"],
    ["emailLifecycle", "EmailSuppressions"],
    // Before the carts: the database refuses to delete a cart that still has a credit line (store credit, Cash App fee).
    [Modules.CART, "CreditLines"],
    [Modules.CART, "Carts", "cart_id"],
    [Modules.ORDER, "Orders", "order_id"],
    [Modules.PAYMENT, "PaymentCollections", "payment_collection_id"],
    [Modules.NOTIFICATION, "Notifications"],
    [Modules.CUSTOMER, "Customers", "customer_id"],
    [Modules.AUTH, "AuthIdentities", "auth_identity_id"],
    ["staff", "StaffRoleAssignments"],
    ["staff", "StaffFlags"],
    [Modules.USER, "Users", "user_id"],
    [Modules.PRODUCT, "Products", "product_id"],
    [Modules.INVENTORY, "InventoryItems", "inventory_item_id"],
    [Modules.PRODUCT, "ProductCategories", "product_category_id"],
    ["deals", "Deals"],
    [Modules.PROMOTION, "Promotions", "promotion_id"],
    [Modules.PRICING, "PriceSets", "price_set_id"],
  ]
  const label = ([key, plural]) => `${key}.${plural}`
  const ids = async ([key, plural]) => (await service(key)[`list${plural}`]({}, { select: ["id"], take: null, withDeleted: true })).map((row) => row.id)
  let baseline = null
  let original = null
  let auditStart = 0
  let inventoryStart = 0
  let regionId = null
  let providers = []
  let suiteState = null
  let trackedInventoryIds = []
  let fixtureProductIds = []
  const journal = path.join(artifacts, "cleanup-journal.json")

  // The shop never loses its last owner, and its database enforces that. So the first staff account this suite makes stays
  // on the copy, and the next browser project or run accepts exactly that one account, as long as it is the owner. More
  // than one, or one with another role, is nothing this suite leaves behind and is refused like any other data.
  async function keptOwner() {
    const rows = (key, plural, select) => service(key)[`list${plural}`]({}, { select, take: null, withDeleted: true })
    const users = (await rows(Modules.USER, "Users", ["id", "email"])).filter((user) => /^checkout-admin-[a-f0-9]{32}@example\.com$/.test(user.email))
    if (users.length !== 1) return new Set()
    const [{ id }] = users
    const roles = (await rows("staff", "StaffRoleAssignments", ["id", "user_id", "role"])).filter((role) => role.user_id === id)
    if (roles.length !== 1 || roles[0].role !== "owner") return new Set()
    const identities = (await rows(Modules.AUTH, "AuthIdentities", ["id", "app_metadata"])).filter((identity) => identity.app_metadata?.user_id === id)
    return new Set([id, roles[0].id, ...identities.map((identity) => identity.id)])
  }

  async function catalogOnly() {
    const kept = await keptOwner()
    for (const definition of definitions.slice(0, 23)) {
      const rows = (await ids(definition)).filter((id) => !kept.has(id))
      if (rows.length) throw new Error(`E2E refuses non-catalog data in ${label(definition)}`)
    }
    const loyalty = await service("loyalty").getSettings()
    const deals = await service("deals").getSettings()
    if (loyalty.program_enabled || deals.first_order_free_shipping_enabled || deals.crypto_discount_enabled ||
        deals.cashapp_fee_enabled) {
      throw new Error("E2E needs a default-off catalog clone")
    }
    const affiliate = await service("affiliate").getSettings()
    const lifecycle = await service("emailLifecycle").getSettings()
    if (affiliate.program_enabled || affiliate.accept_applications || lifecycle.abandoned_enabled) {
      throw new Error("E2E refuses enabled affiliate or abandoned-email programs")
    }
  }

  async function preflight() {
    if (fs.existsSync(journal)) throw new Error("E2E requires review of its previous cleanup journal")
    await catalogOnly()
    fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 })
    const backup = nativeDatabaseOptions(process.env)
    execFileSync("pg_dump", ["--dbname", backup.connectionString, "-Fc", "--file", path.join(artifacts, "catalog-before.dump")], {
      env: backup.env, stdio: "ignore",
    })
    return { catalog_only: true, backup_created: true }
  }

  async function prepare() {
    await catalogOnly()
    if (!fs.existsSync(path.join(artifacts, "catalog-before.dump"))) throw new Error("E2E requires its catalog backup first")
    baseline = {}
    for (const definition of definitions) baseline[label(definition)] = await ids(definition)
    original = {
      deals: await service("deals").getSettings(),
      loyalty: await service("loyalty").getSettings(),
      deals_rows: await service("deals").listDealsSettings({}, { take: null }),
      loyalty_rows: await service("loyalty").listLoyaltySettings({}, { take: null }),
      inventory_levels: await service(Modules.INVENTORY).listInventoryLevels({}, { select: ["id", "stocked_quantity", "reserved_quantity"], take: null }),
    }
    auditStart = (await service("staff").listAndCountStaffAuditEntries({}, { take: 0, select: ["id"] }))[1]
    inventoryStart = (await service("inventoryLedger").listAndCountInventoryMovements({}, { take: 0, select: ["id"] }))[1]
    const { loadStoreContext } = require("../../backend/src/lib/deals/catalog")
    const context = await loadStoreContext(container)
    regionId = context.region_id
    const [region] = (await query.graph({ entity: "region", fields: ["id", "payment_providers.id"], filters: { id: regionId } })).data
    providers = region.payment_providers.map((provider) => provider.id)
    // No personal data or credential is written in this journal.
    const writeJournal = () => fs.writeFileSync(journal, JSON.stringify({ baseline, original, regionId, providers }), { mode: 0o600 })
    writeJournal()
    suiteState = { baseline, original, providers, auditStart, inventoryStart }
    const suffix = randomUUID().replace(/-/g, "")
    const email = `checkout-admin-${suffix}@example.com`
    const password = randomBytes(32).toString("base64url")
    const { result: users } = await flows.createUsersWorkflow(container).run({ input: { users: [{ email }] } })
    const registered = await service(Modules.AUTH).register("emailpass", { body: { email, password }, url: "", headers: {}, query: {}, protocol: "" })
    if (!registered.success || !registered.authIdentity) throw new Error("E2E could not create fixture staff identity")
    await service(Modules.AUTH).updateAuthIdentities({ id: registered.authIdentity.id, app_metadata: { user_id: users[0].id } })
    await service("staff").createStaffRoleAssignments({ user_id: users[0].id, role: "owner", assigned_by: "e2e-fixture" })
    if (!baseline["staff.StaffRoleAssignments"].length) {
      const kept = await keptOwner()
      for (const definition of definitions) {
        const known = baseline[label(definition)]
        for (const id of await ids(definition)) if (kept.has(id) && !known.includes(id)) known.push(id)
      }
      writeJournal()
    }
    const categories = await service(Modules.PRODUCT).createProductCategories([{ name: "Checkout fixtures", handle: `checkout-fixtures-${suffix}`, is_active: true, is_internal: false }])
    const [profile] = (await query.graph({ entity: "shipping_profile", fields: ["id"], filters: { type: "default" } })).data
    const [location] = (await query.graph({ entity: "stock_location", fields: ["id"] })).data
    if (!profile || !location || !regionId || !context.sales_channel_id) throw new Error("E2E needs the seeded store, warehouse and shipping profile")
    const sizes = ["0.125oz", "0.25oz", "0.5oz", "1oz"]
    const amounts = [98.99, 99, 149, 600]
    const { result: products } = await flows.createProductsWorkflow(container).run({ input: { products: [0, 1].map((index) => ({
      title: `Checkout fixture ${index + 1}`,
      handle: `checkout-fixture-${suffix}-${index}`,
      status: "published",
      category_ids: [categories[0].id],
      shipping_profile_id: profile.id,
      sales_channels: [{ id: context.sales_channel_id }],
      options: [{ title: "Size", values: sizes }],
      variants: sizes.map((title, size) => ({
        title, sku: `checkout-${suffix}-${index}-${size}`, manage_inventory: true, allow_backorder: false,
        options: { Size: title }, metadata: { denomination: [0.125, 0.25, 0.5, 1][size] },
        prices: [{ currency_code: "usd", amount: amounts[size] }],
      })),
      metadata: { e2e_fixture: true },
    })) } })
    fixtureProductIds = products.map((product) => product.id)
    const variantRows = (await query.graph({ entity: "product_variant", fields: ["id", "title", "product_id", "inventory_items.inventory_item_id"], filters: { product_id: products.map((product) => product.id) } })).data
    const inventoryIds = variantRows.flatMap((variant) => variant.inventory_items.map((item) => item.inventory_item_id))
    trackedInventoryIds = inventoryIds
    await service(Modules.INVENTORY).createInventoryLevels(inventoryIds.map((id) => ({ inventory_item_id: id, location_id: location.id, stocked_quantity: 20 })))
    const deal = await service("deals").createDeals({
      id: `checkout-bundle-${suffix}`, title: "Checkout fixture mix", status: "draft", category_handles: [categories[0].handle],
      variations: [{ total_units: 2, denomination_per_unit: 0.125, unit_label: "oz", fixed_price_cents: 9500 }],
      default_variation_index: 0, max_per_strain: 1, low_stock_threshold: 0, sort_order: 0,
    })
    return {
      admin: { email, password }, regionId, providers,
      dealId: deal.id,
      products: products.map((product) => ({ id: product.id, handle: product.handle, title: product.title,
        variants: variantRows.filter((variant) => variant.product_id === product.id).map((variant) => ({ id: variant.id, title: variant.title })) })),
      dealsSettings: original.deals,
      loyaltySettings: original.loyalty,
    }
  }

  async function importedCustomer({ email }) {
    if (!/^checkout-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("E2E refuses a non-fixture address")
    const { result: customers } = await flows.createCustomersWorkflow(container).run({ input: { customersData: [{
      email, first_name: "Checkout", last_name: "Fixture", has_account: true,
      metadata: { legacy_user_id: `fixture-${randomUUID()}` },
    }] } })
    const customer = customers[0]
    const { ensureAccount } = require("../../backend/src/lib/loyalty/service")
    const account = await ensureAccount(container, customer.id)
    await service("loyalty").updateLoyaltyAccounts({ id: account.id, legacy_user_id: customer.metadata.legacy_user_id })
    const password = randomBytes(32).toString("base64url")
    const registration = await service(Modules.AUTH).register("emailpass", { body: { email, password }, url: "", headers: {}, query: {}, protocol: "" })
    if (!registration.success || !registration.authIdentity) throw new Error("E2E could not register imported fixture identity")
    await service(Modules.AUTH).updateAuthIdentities({ id: registration.authIdentity.id, app_metadata: { customer_id: customer.id } })
    return { id: customer.id, password }
  }

  async function mail({ email, template, resourceId }) {
    if (!/^checkout-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("E2E refuses a non-fixture address")
    const rows = await service(Modules.NOTIFICATION).listNotifications({ to: email, template, ...(resourceId ? { resource_id: resourceId } : {}) }, { take: 100 })
    return rows.map(mailView)
  }

  async function fixtureCart(cartId) {
    if (!baseline || typeof cartId !== "string" || baseline[`${Modules.CART}.Carts`]?.includes(cartId)) {
      throw new Error("E2E refuses a cart outside the current test")
    }
    const [cart] = await service(Modules.CART).listCarts({ id: cartId }, { select: ["id", "email", "completed_at"], take: 1 })
    if (!cart || !/^checkout-[a-z0-9-]+@example\.com$/.test(cart.email || "")) {
      throw new Error("E2E refuses a non-fixture cart")
    }
    return cart
  }

  async function refuseCompletion({ cartId, reason }) {
    const reasons = {
      unverified_crypto: /was not authorized with the provider/i,
      stale_pricing: /price for this payment method changed/i,
      unavailable_credit: /store credit is not available right now/i,
      canceled_cashapp: /Cash App payment was canceled/i,
    }
    if (!Object.hasOwn(reasons, reason)) throw new Error("E2E refuses an unknown completion scenario")
    const cart = await fixtureCart(cartId)
    if (cart.completed_at) throw new Error("E2E refusal needs an incomplete cart")
    const orderDefinition = definitions.find(([key, plural]) => key === Modules.ORDER && plural === "Orders")
    const reservationDefinition = definitions[0]
    const beforeOrders = await ids(orderDefinition)
    const beforeReservations = await ids(reservationDefinition)
    let result
    let errors = []
    try {
      // Use the real workflow and its registered validate hook. Never call a guard in place of completion.
      const completed = await flows.completeCartWorkflow(container).run({ input: { id: cartId }, throwOnError: false })
      result = completed.result
      errors = completed.errors || []
    } catch (error) { errors = [{ error }] }
    const after = await fixtureCart(cartId)
    const linked = (await query.graph({ entity: "order_cart", fields: ["order_id"], filters: { cart_id: cartId } })).data
    // Neither complete cart responses nor provider error text crosses the pipe.
    return {
      refused: errors.length > 0 && !result?.id,
      reason_matches: errors.some((entry) => reasons[reason].test(String(entry.error?.message || ""))),
      new_orders: createdIds(beforeOrders, await ids(orderDefinition)).length,
      new_reservations: createdIds(beforeReservations, await ids(reservationDefinition)).length,
      cart_completed: Boolean(after.completed_at), linked_order: linked.length > 0,
    }
  }

  async function cashAppSession({ cartId }) {
    await fixtureCart(cartId)
    const [cart] = (await query.graph({
      entity: "cart", fields: ["id", "payment_collection.payment_sessions.id", "payment_collection.payment_sessions.provider_id"],
      filters: { id: cartId },
    })).data
    const sessions = cart?.payment_collection?.payment_sessions || []
    if (sessions.length !== 1 || sessions[0].provider_id !== "pp_cashapp_default") throw new Error("E2E needs one fixture Cash App session")
    return service(Modules.PAYMENT).retrievePaymentSession(sessions[0].id)
  }

  async function stalePaymentAmount({ cartId }) {
    const session = await cashAppSession({ cartId })
    if (session.status !== "pending") throw new Error("E2E stale amount needs a pending session")
    const amount = (cents(session.amount) + 1) / 100
    const updated = await service(Modules.PAYMENT).updatePaymentSession({
      id: session.id, amount, currency_code: session.currency_code, data: session.data,
    })
    return { stale_amount: cents(updated.amount) === cents(session.amount) + 1 }
  }

  async function canceledCashApp({ cartId }) {
    const session = await cashAppSession({ cartId })
    // Reproduce a completion retry after compensation canceled an authorized manual payment.
    const payments = service(Modules.PAYMENT)
    const payment = await payments.authorizePaymentSession(session.id, {})
    if (!payment || payment.captured_at) throw new Error("E2E needs an unpaid fixture payment")
    await payments.cancelPayment(payment.id)
    const authorized = await payments.retrievePaymentSession(session.id)
    const canceled = await payments.retrievePayment(payment.id)
    return { session_authorized: authorized.status === "authorized", payment_canceled: Boolean(canceled.canceled_at) }
  }

  async function taxProfile({ shippingOptionId }) {
    return configuredTaxProfile(service(Modules.TAX), fixtureProductIds, shippingOptionId)
  }

  async function stock() {
    if (!trackedInventoryIds.length) throw new Error("E2E fixture inventory is not initialized")
    const levels = await service(Modules.INVENTORY).listInventoryLevels({ inventory_item_id: trackedInventoryIds }, {
      select: ["stocked_quantity", "reserved_quantity"], take: null,
    })
    return {
      stocked_units: levels.reduce((sum, level) => sum + Number(level.stocked_quantity), 0),
      reserved_units: levels.reduce((sum, level) => sum + Number(level.reserved_quantity), 0),
    }
  }

  async function beginTest() {
    baseline = {}
    for (const definition of definitions) baseline[label(definition)] = await ids(definition)
    original = {
      deals: await service("deals").getSettings(),
      loyalty: await service("loyalty").getSettings(),
      deals_rows: await service("deals").listDealsSettings({}, { take: null }),
      loyalty_rows: await service("loyalty").listLoyaltySettings({}, { take: null }),
      inventory_levels: await service(Modules.INVENTORY).listInventoryLevels({}, { select: ["id", "stocked_quantity", "reserved_quantity"], take: null }),
    }
    auditStart = (await service("staff").listAndCountStaffAuditEntries({}, { take: 0, select: ["id"] }))[1]
    inventoryStart = (await service("inventoryLedger").listAndCountInventoryMovements({}, { take: 0, select: ["id"] }))[1]
    return { isolated: true }
  }

  async function cleanup() {
    if (!baseline) return { cleaned: true, retained_audit_rows: 0, retained_inventory_rows: 0 }
    // Cancel through the real workflow to release stock and restore reserved credit, before deleting fixtures.
    const orders = await service(Modules.ORDER).listOrders({}, { select: ["id", "status"], take: null })
    const originalOrders = new Set(baseline[`${Modules.ORDER}.Orders`])
    for (const order of orders) {
      if (!originalOrders.has(order.id) && order.status !== "canceled") {
        await flows.cancelOrderWorkflow(container).run({ input: { order_id: order.id, no_notification: true } })
      }
    }
    await flows.updateRegionsWorkflow(container).run({ input: { selector: { id: regionId }, update: { payment_providers: providers } } })
    await service("deals").saveSettings(original.deals)
    const { syncFirstOrderPromotion } = require("../../backend/src/lib/pricing-rules/first-order-promotion")
    await syncFirstOrderPromotion(container, original.deals)
    if (original.loyalty_rows.length) await service("loyalty").updateLoyaltySettings(original.loyalty_rows)
    // Wait for asynchronous order/cancel subscribers, then do two passes to catch delayed notification rows.
    for (let pass = 0; pass < 2; pass += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      for (const definition of definitions) {
        const [key, plural, linkKey] = definition
        const created = createdIds(baseline[label(definition)], await ids(definition))
        if (!created.length) continue
        if (key === Modules.PRODUCT && plural === "Products") {
          await flows.deleteProductsWorkflow(container).run({ input: { ids: created } })
          await service(key).deleteProducts(created)
        } else {
          await service(key)[`delete${plural}`](created)
          if (linkKey) {
            const [errors] = await link.delete({ [key]: { [linkKey]: created } })
            if (errors?.length) throw new Error(`E2E could not remove links for ${label(definition)}`)
          }
        }
      }
    }
    for (const [key, plural] of [["deals", "DealsSettings"], ["loyalty", "LoyaltySettings"]]) {
      const before = key === "deals" ? original.deals_rows : original.loyalty_rows
      const originalIds = new Set(before.map((row) => row.id || row.key))
      const rows = await service(key)[`list${plural}`]({}, { take: null })
      const created = rows.filter((row) => !originalIds.has(row.id || row.key)).map((row) => row.id || row.key)
      if (created.length) await service(key)[`delete${plural}`](created)
    }
    for (const definition of definitions) {
      const after = (await ids(definition)).sort()
      const before = [...baseline[label(definition)]].sort()
      if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error(`E2E cleanup left changed rows in ${label(definition)}`)
    }
    const levels = await service(Modules.INVENTORY).listInventoryLevels({}, { select: ["id", "stocked_quantity", "reserved_quantity"], take: null })
    const stockView = (rows) => rows.map((row) => ({ id: row.id, stocked: Number(row.stocked_quantity), reserved: Number(row.reserved_quantity) })).sort((a, b) => a.id.localeCompare(b.id))
    if (JSON.stringify(stockView(levels)) !== JSON.stringify(stockView(original.inventory_levels))) {
      throw new Error("E2E cleanup changed the original stock levels")
    }
    const auditEnd = (await service("staff").listAndCountStaffAuditEntries({}, { take: 0, select: ["id"] }))[1]
    // Security and inventory history are immutable. Never defeat either trigger or service guard.
    const retained = auditEnd - auditStart
    const inventoryEnd = (await service("inventoryLedger").listAndCountInventoryMovements({}, { take: 0, select: ["id"] }))[1]
    const retainedInventory = inventoryEnd - inventoryStart
    if (retained < 0 || retainedInventory < 0) throw new Error("E2E cleanup changed append-only history")
    fs.writeFileSync(path.join(artifacts, "cleanup-summary.json"), JSON.stringify({ cleaned_mutable_rows: true, retained_audit_rows: retained, retained_inventory_rows: retainedInventory }), { mode: 0o600 })
    baseline = suiteState?.baseline || null
    original = suiteState?.original || null
    providers = suiteState?.providers || []
    auditStart = suiteState?.auditStart || 0
    inventoryStart = suiteState?.inventoryStart || 0
    return { cleaned: true, retained_audit_rows: retained, retained_inventory_rows: retainedInventory }
  }

  async function finish() {
    if (!suiteState && !baseline) return { cleaned: true, retained_audit_rows: 0, retained_inventory_rows: 0 }
    if (suiteState) {
      baseline = suiteState.baseline
      original = suiteState.original
      providers = suiteState.providers
      auditStart = suiteState.auditStart
      inventoryStart = suiteState.inventoryStart
    }
    const result = await cleanup()
    suiteState = null
    baseline = null
    if (fs.existsSync(journal)) fs.unlinkSync(journal)
    return result
  }

  const commands = { preflight, prepare, beginTest, importedCustomer, mail, refuseCompletion, canceledCashApp, stalePaymentAmount, taxProfile, stock, cleanup, finish }
  const lines = readline.createInterface({ input: process.stdin })
  try {
    for await (const line of lines) {
      const message = JSON.parse(line)
      try {
        if (!commands[message.method]) throw new Error("Unknown E2E fixture command")
        const result = await commands[message.method](message.input)
        process.stdout.write(`E2E_RPC:${JSON.stringify({ id: message.id, result })}\n`)
      } catch (error) {
        // Do not forward exception messages from providers or database clients: they can contain credentials.
        const table = nonCatalogTable(error, definitions.slice(0, 23).map(label))
        process.stdout.write(`E2E_RPC:${JSON.stringify({ id: message.id, error: table
          ? `E2E refuses non-catalog data in ${table}; no private values read`
          : `E2E fixture command failed: ${message.method}; cleanup journal preserved if needed` })}\n`)
      }
    }
  } finally {
    await finish()
  }
}

// `medusa exec` runs the default export. A function of its own: with module.exports itself Medusa looks for a default without end.
module.exports.default = (context) => module.exports(context)
