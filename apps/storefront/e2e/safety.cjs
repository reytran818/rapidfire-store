const path = require("node:path")
const { rejectLibpqOverrides, validateDatabaseUrl } = require("./database.cjs")

const backendUrl = "http://127.0.0.1:12030"
const storefrontUrl = "http://127.0.0.1:12031"
const artifacts = path.resolve(__dirname, "../../../../../lanes/e2e-checkout-tests-3/out/e2e")

function allowedDestination(host, port, database = false) {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host) &&
    (database ? [12030, 12031, 5432, 12990] : [12030, 12031]).includes(Number(port))
}

function checkEnvironment(env, requirePayment = true) {
  if (env.NODE_ENV === "production") throw new Error("E2E refuses production")
  rejectLibpqOverrides(env)
  validateDatabaseUrl(env.DATABASE_URL)
  let redis
  try {
    redis = new URL(env.REDIS_URL)
  } catch {
    throw new Error("E2E needs the lane database and Redis")
  }
  if (redis.protocol !== "redis:" || redis.hostname !== "127.0.0.1" || redis.port !== "12990" || redis.pathname !== "/3" || redis.search) {
    throw new Error("E2E refuses Redis outside this lane")
  }
  for (const key of ["MEDUSA_BACKEND_URL", "NEXT_PUBLIC_MEDUSA_BACKEND_URL"]) {
    if (env[key] && !laneUrl(env[key], 12030)) throw new Error(`E2E refuses ${key} outside this lane`)
  }
  for (const key of ["NEXT_PUBLIC_BASE_URL", "STOREFRONT_URL"]) {
    if (env[key] && !laneUrl(env[key], 12031)) throw new Error(`E2E refuses ${key} outside this lane`)
  }
  if (!env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY) throw new Error("E2E needs the lane publishable key")
  if (env.EMAIL_PROVIDER && env.EMAIL_PROVIDER !== "local") throw new Error("E2E needs local email only")
  if (env.FILE_PROVIDER && env.FILE_PROVIDER !== "local") throw new Error("E2E needs local file storage only")
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue
    if (/(?:API_KEY|ACCESS_TOKEN|CLIENT_SECRET|PRIVATE_KEY|SECRET_ACCESS_KEY|ACCESS_KEY_ID|AUTH_TOKEN)$/.test(key) ||
        /^(?:NEXT_PUBLIC_)?(?:STRIPE|OCTOPAY|SQUARE|GOOGLE|APPLE)_.*(?:KEY|TOKEN|SECRET|CLIENT_ID|TEAM_ID|KEY_ID|APP_ID|APPLICATION_ID|MERCHANT_ID|ACCOUNT_ID|PRIVATE_KEY_PATH)$/.test(key) ||
        /^CRYPTO_WALLET_/.test(key) || key === "CASHAPP_CASHTAG" || key === "STAFF_ALERT_EMAILS" || key === "DOTENV_KEY") {
      throw new Error(`E2E refuses configured credentials or recipients: ${key}`)
    }
    if ((/TRACKING_ENABLED|FINGERPRINT_ENABLED|AFFILIATE.*ENABLED/.test(key) && !["false", "0"].includes(value.trim().toLowerCase())) ||
        /PIXEL_ID|MEASUREMENT_ID|SOCIAL.*CLIENT_ID/.test(key) ||
        ["NEXT_PUBLIC_GA4_ID", "NEXT_PUBLIC_CLARITY_ID", "CONSENT_MODE", "NEXT_PUBLIC_CONSENT_MODE"].includes(key)) {
      throw new Error(`E2E refuses tracking or social configuration: ${key}`)
    }
  }
  if (requirePayment && env.ALLOW_TEST_PAYMENT_PROVIDER !== "true") {
    throw new Error("E2E test payment provider is disabled. This runner never enables it. An authorized test lane must already allow it.")
  }
}

function laneUrl(value, port) {
  try {
    const url = new URL(value)
    return url.protocol === "http:" && allowedDestination(url.hostname, port) && url.port === String(port) &&
      !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash
  } catch { return false }
}

function cents(amount) {
  if (amount === undefined || amount === null || amount === "" || !Number.isFinite(Number(amount))) {
    throw new Error("Missing or invalid money amount")
  }
  return Math.round(Number(amount) * 100)
}

const requestFailures = ["socket hang up", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "Timeout", "disposed", "aborted", "closed"]

/** The message of a failed request can hold addresses, tokens and passwords: of it only one of the words above is passed on.
 * @template T
 * @param {() => Promise<T>} request
 * @returns {Promise<T>}
 */
async function safeRequest(request) {
  try { return await request() } catch (error) {
    const kind = requestFailures.find((word) => String(error?.message).includes(word)) ?? "unknown reason"
    throw new Error(`E2E request failed (${kind}); sensitive request details suppressed`)
  }
}

function nonCatalogTable(error, tables) {
  return tables.find((table) => error instanceof Error && error.message === `E2E refuses non-catalog data in ${table}`)
}

function exactStablecoinAmount(totalCents, dust, decimals) {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0 || !/^\d+$/.test(String(dust)) ||
      BigInt(dust) < BigInt(1) || BigInt(dust) > BigInt(9999) || !Number.isInteger(decimals) || decimals < 2 || decimals > 18) {
    throw new Error("Invalid stablecoin quote")
  }
  return (BigInt(totalCents) * BigInt(10) ** BigInt(decimals - 2) + BigInt(dust)).toString()
}

// Bounded exact-sum search: never round a near miss up to a shipping threshold.
function selectThresholdItems(variants, target) {
  const states = new Map([[0, []]])
  for (const variant of variants) {
    if (!Number.isInteger(variant.price_cents) || variant.price_cents <= 0) continue
    const before = Array.from(states.entries())
    const limit = Math.min(Math.floor(Number(variant.available) || 0), Math.floor(target / variant.price_cents), 50)
    for (const [sum, items] of before) {
      for (let quantity = 1; quantity <= limit; quantity += 1) {
        const next = sum + quantity * variant.price_cents
        if (next > target) break
        if (!states.has(next)) states.set(next, [...items, { variant_id: variant.id, quantity }])
      }
    }
    if (states.has(target)) return states.get(target)
  }
  throw new Error("Catalog cannot produce the requested exact subtotal within stock limits")
}

async function configuredTaxProfile(tax, fixtureProductIds, shippingOptionId) {
  if (fixtureProductIds.length !== 2 || typeof shippingOptionId !== "string") throw new Error("E2E fixture tax inputs unavailable")
  const regions = await tax.listTaxRegions({ country_code: "us" }, { take: null })
  if (regions.some((region) => region.provider_id && !["system", "tp_system"].includes(region.provider_id))) {
    throw new Error("E2E refuses a nonlocal tax provider")
  }
  const lines = await tax.getTaxLines([
    ...fixtureProductIds.map((product_id) => ({ id: product_id, product_id, quantity: 1, unit_price: 99, currency_code: "usd" })),
    { id: shippingOptionId, shipping_option_id: shippingOptionId, unit_price: 3.99, currency_code: "usd" },
  ], { address: { country_code: "us", province_code: "ca", postal_code: "90001" } })
  const bps = (id, field) => {
    const rates = lines.filter((line) => line[field] === id).map((line) => Number(line.rate) * 100)
    if (!rates.every((rate) => Number.isSafeInteger(rate) && rate >= 0)) throw new Error("E2E unsupported tax precision")
    return rates.reduce((sum, rate) => sum + rate, 0)
  }
  const itemTaxBps = bps(fixtureProductIds[0], "line_item_id")
  if (bps(fixtureProductIds[1], "line_item_id") !== itemTaxBps) throw new Error("E2E fixture products need matching tax rates")
  // Read configured applicable rates, never a reported cart tax or total. Do not change tax settings.
  return { itemTaxBps, shippingTaxBps: bps(shippingOptionId, "shipping_line_id") }
}


// The oracle takes fixture inputs only. No cart, collection, session or order total is an input.
function expectedCheckout({ itemSubtotalCents, shippingCents, discountCents = 0, storeCreditCents = 0,
  itemTaxBps = 0, shippingTaxBps = 0, cryptoDiscountBps = 0, cashAppFeeBps = 0 }) {
  const inputs = [itemSubtotalCents, shippingCents, discountCents, storeCreditCents,
    itemTaxBps, shippingTaxBps, cryptoDiscountBps, cashAppFeeBps]
  if (!inputs.every((value) => Number.isSafeInteger(value) && value >= 0) || discountCents > itemSubtotalCents) {
    throw new Error("Invalid independent checkout inputs")
  }
  const percentage = (base, bps) => Number((BigInt(base) * BigInt(bps) + BigInt(5000)) / BigInt(10000))
  const netItems = itemSubtotalCents - discountCents
  const itemTax = percentage(netItems, itemTaxBps)
  const shippingTax = percentage(shippingCents, shippingTaxBps)
  const itemTotalCents = netItems + itemTax
  const shippingTotalCents = shippingCents + shippingTax
  const cryptoDiscountCents = percentage(itemTotalCents, cryptoDiscountBps)
  const cashAppFeeCents = percentage(itemTotalCents + shippingTotalCents, cashAppFeeBps)
  const totalCents = itemTotalCents + shippingTotalCents - cryptoDiscountCents + cashAppFeeCents - storeCreditCents
  if (![itemTotalCents, shippingTotalCents, totalCents].every(Number.isSafeInteger) || totalCents < 0) {
    throw new Error("Invalid independent checkout total")
  }
  return { totalCents, taxCents: itemTax + shippingTax, itemTotalCents, shippingTotalCents, cryptoDiscountCents, cashAppFeeCents }
}

// Bodies and one-time links never leave the fixture process, even on assertion failure.
function mailView(row) {
  const text = typeof row.data?.text === "string" ? row.data.text : ""
  const money = (label) => {
    const lines = text.split(/\r?\n/).filter((line) => line.startsWith(`${label}: `))
    if (lines.length !== 1) return null
    const value = lines[0].slice(label.length + 2)
    if (!/^[+-]?\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(value)) return null
    const sign = value.startsWith("-") ? -1 : 1
    const amount = Number(value.replace(/[+$,\-]/g, ""))
    const result = Math.round(amount * 100) * sign
    return Number.isSafeInteger(result) ? result : null
  }
  return {
    id: row.id, status: row.status, template: row.template, resource_id: row.resource_id,
    money: { total_cents: money("Total (tax included)"), amount_cents: money("Amount"), store_credit_cents: money("Store credit") },
    checks: {
      reset_link: text.includes("/us/account/reset-password?"),
      claim_window: text.includes("15 minutes"),
      lane_url: text.includes(`${storefrontUrl}/`),
    },
  }
}

module.exports = { configuredTaxProfile, expectedCheckout, mailView, checkEnvironment, allowedDestination, backendUrl, storefrontUrl, artifacts, cents, exactStablecoinAmount, selectThresholdItems, safeRequest, nonCatalogTable }
