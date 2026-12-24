import { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createShippingOptionsWorkflow,
  deleteShippingOptionsWorkflow,
  updateShippingOptionsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  CRYPTO_PAYMENT_PROVIDER_ID,
  syncRegionPaymentProviders,
} from "../lib/payment-providers"
import { requireWarehouse, WAREHOUSE_NAME } from "../lib/store-bootstrap"

// Idempotent store setup, run after `medusa db:migrate` (whose initial-data-seed
// migration script bootstraps a fresh database) and before the imports:
//  1. region payment providers: the always-authorizing pp_system_default is
//     REMOVED unless ALLOW_TEST_PAYMENT_PROVIDER=true is set and NODE_ENV is not
//     production (default deny; only a local .env sets it). The crypto provider
//     is removed from every region unless CRYPTO_PAYMENTS_ENABLED is exactly
//     true; when enabled it is added to the US region if registered.
//     NOTE: re-running this script resets the shipping option prices to the
//     launch rule below. Run it on first setup and when payment providers or
//     shipping rules must change; enable-crypto-payment.ts is the safe
//     per-deploy guard (providers only).
//  2. US fulfillment set + service zone on the Rapidfire Warehouse, and the
//     launch shipping rule as one Medusa shipping option.
//
// Launch rule: the old app's production tiers (adminSettings.rewards_config,
// see docs/previous-app-ux.md): $12.99 under $99, $3.99 from $99, free
// from $149. The tiers are price rules on one option (item_total), so Medusa
// prices it; there is no custom shipping code. Medusa's item_total is net of
// promotions (open owner decision on whether coupons count toward a tier).
// First-order free shipping is not implemented (open owner decision).
//
// Run: npx medusa exec ./src/scripts/setup-store.ts
const FULFILLMENT_SET_NAME = "Rapidfire Warehouse delivery"
const SERVICE_ZONE_NAME = "United States"
const SHIPPING_OPTION_NAME = "Standard Shipping"
const RETIRED_OPTION_NAMES = ["Rapidfire Bridge Shipping"]

const BASE_RATE = 12.99
const REDUCED_RATE = 3.99
const REDUCED_RATE_FROM = 99
const FREE_SHIPPING_FROM = 149

const desiredPrices = [
  { currency_code: "usd", amount: BASE_RATE },
  {
    currency_code: "usd",
    amount: REDUCED_RATE,
    rules: [
      { attribute: "item_total", operator: "gte" as const, value: REDUCED_RATE_FROM },
      { attribute: "item_total", operator: "lt" as const, value: FREE_SHIPPING_FROM },
    ],
  },
  {
    currency_code: "usd",
    amount: 0,
    rules: [
      { attribute: "item_total", operator: "gte" as const, value: FREE_SHIPPING_FROM },
    ],
  },
]

export default async function setupStore({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const fulfillment = container.resolve(Modules.FULFILLMENT)

  // The bootstrap migration must have run (clear error if it did not).
  await requireWarehouse(container)
  const { data: locations } = await query.graph({
    entity: "stock_location",
    fields: ["id", "name", "fulfillment_sets.id", "fulfillment_sets.name"],
    filters: { name: WAREHOUSE_NAME },
  })
  const location = locations[0]

  // Region payment providers ---------------------------------------------------
  const providers = await syncRegionPaymentProviders(container, {
    ensure: [CRYPTO_PAYMENT_PROVIDER_ID],
  })
  logger.info(
    providers.changed
      ? `Region ${providers.regionName} payment providers: ${providers.before.join(", ") || "(none)"} -> ${providers.after.join(", ") || "(none)"}`
      : `Region ${providers.regionName} payment providers are up to date: ${providers.after.join(", ") || "(none)"}`
  )
  if (providers.missing.length) {
    logger.warn(
      `Payment provider(s) not registered, skipped: ${providers.missing.join(", ")}`
    )
  }

  // Fulfillment set + US service zone ---------------------------------------
  let fulfillmentSetId: string | undefined = (
    location.fulfillment_sets ?? []
  ).find((set: any) => set?.name === FULFILLMENT_SET_NAME)?.id
  if (!fulfillmentSetId) {
    const fulfillmentSet = await fulfillment.createFulfillmentSets({
      name: FULFILLMENT_SET_NAME,
      type: "shipping",
      service_zones: [
        {
          name: SERVICE_ZONE_NAME,
          geo_zones: [{ country_code: "us", type: "country" }],
        },
      ],
    })
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
      [Modules.FULFILLMENT]: { fulfillment_set_id: fulfillmentSet.id },
    })
    fulfillmentSetId = fulfillmentSet.id
    logger.info(`Created fulfillment set ${fulfillmentSet.id}`)
  }
  const zones = await fulfillment.listServiceZones({
    fulfillment_set: { id: fulfillmentSetId },
  })
  const zone = zones.find((z) => z.name === SERVICE_ZONE_NAME) ?? zones[0]
  if (!zone) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "Fulfillment set has no service zone"
    )
  }

  // Shipping option ------------------------------------------------------------
  const { data: profiles } = await query.graph({
    entity: "shipping_profile",
    fields: ["id"],
  })
  if (!profiles[0]) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No shipping profile found"
    )
  }

  const { data: options } = await query.graph({
    entity: "shipping_option",
    fields: [
      "id",
      "name",
      "service_zone_id",
      "prices.id",
      "prices.amount",
      "prices.currency_code",
      "prices.price_rules.attribute",
      "prices.price_rules.operator",
      "prices.price_rules.value",
    ],
  })
  const existing = options.find(
    (o: any) => o.name === SHIPPING_OPTION_NAME && o.service_zone_id === zone.id
  )

  if (!existing) {
    const { result } = await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: SHIPPING_OPTION_NAME,
          price_type: "flat",
          provider_id: "manual_manual",
          service_zone_id: zone.id,
          shipping_profile_id: profiles[0].id,
          type: {
            label: "Standard",
            description: `$${BASE_RATE} under $${REDUCED_RATE_FROM}, $${REDUCED_RATE} from $${REDUCED_RATE_FROM}, free from $${FREE_SHIPPING_FROM}.`,
            code: "standard",
          },
          prices: desiredPrices,
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    logger.info(`Created shipping option ${result[0].id}`)
  } else {
    const matches = (price: any, want: (typeof desiredPrices)[number]) => {
      const rules = price.price_rules ?? []
      const wantRules = want.rules ?? []
      return (
        price.currency_code === want.currency_code &&
        Number(price.amount) === want.amount &&
        rules.length === wantRules.length &&
        wantRules.every((w) =>
          rules.some(
            (r: any) =>
              r.attribute === w.attribute &&
              r.operator === w.operator &&
              Number(r.value) === w.value
          )
        )
      )
    }
    const current: any[] = (existing as any).prices ?? []
    const upToDate =
      current.length === desiredPrices.length &&
      desiredPrices.every((want) => current.some((p: any) => matches(p, want)))
    if (upToDate) {
      logger.info(`Shipping option ${existing.id} is up to date`)
    } else {
      await updateShippingOptionsWorkflow(container).run({
        input: [{ id: existing.id, prices: desiredPrices }],
      })
      logger.info(`Updated prices of shipping option ${existing.id}`)
    }
  }

  // Retire options from the abandoned checkout bridge ---------------------------
  const retired = options.filter((o: any) =>
    RETIRED_OPTION_NAMES.includes(o.name)
  )
  if (retired.length) {
    await deleteShippingOptionsWorkflow(container).run({
      input: { ids: retired.map((o: any) => o.id) },
    })
    logger.info(`Deleted ${retired.length} retired shipping option(s)`)
  }
}
