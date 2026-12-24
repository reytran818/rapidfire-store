import { isCryptoPaymentsEnabled } from "./crypto-payments"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createStockLocationsWorkflow,
  createStoresWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  CRYPTO_PAYMENT_PROVIDER_ID,
  isSystemPaymentProviderAllowed,
  planRegionPaymentProviders,
  STORE_COUNTRY,
} from "./payment-providers"

export const STORE_NAME = "Rapidfire"
export const CURRENCY_CODE = "usd"
export const REGION_NAME = "United States"
export const WAREHOUSE_NAME = "Rapidfire Warehouse"
export const DEFAULT_SALES_CHANNEL_NAME = "Default Sales Channel"
export const PUBLISHABLE_KEY_TITLE = "Default Publishable API Key"

export const BOOTSTRAP_HINT =
  "run `npx medusa db:migrate` (its initial-data-seed migration script bootstraps a fresh database); " +
  "if migrations already ran without it, run `npx medusa exec ./src/scripts/bootstrap-store.ts`"

// Shown by the import and setup scripts when the warehouse is missing.
export function missingWarehouseError(): MedusaError {
  return new MedusaError(
    MedusaError.Types.NOT_FOUND,
    `Stock location "${WAREHOUSE_NAME}" not found: the store was never bootstrapped. ` +
      `On a fresh database ${BOOTSTRAP_HINT}; it creates the store, US region, ` +
      `warehouse, default sales channel and publishable key. Then run ` +
      `src/scripts/setup-store.ts before importing data.`
  )
}

export async function findWarehouse(
  container: MedusaContainer
): Promise<{ id: string; name: string } | undefined> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "stock_location",
    fields: ["id", "name"],
    filters: { name: WAREHOUSE_NAME },
  })
  return data[0] as { id: string; name: string } | undefined
}

export async function requireWarehouse(
  container: MedusaContainer
): Promise<{ id: string; name: string }> {
  const warehouse = await findWarehouse(container)
  if (!warehouse) {
    throw missingWarehouseError()
  }
  return warehouse
}

export type BootstrapSummary = {
  store_id: string
  sales_channel_id: string
  publishable_key_id: string
  region_id: string
  warehouse_id: string
  created: string[]
}

// Rapid Fire's first-boot data. Creates exactly: the store (USD only), the
// default sales channel, the publishable API key, the US region with a US tax
// region, and the "Rapidfire Warehouse" stock location linked to the sales
// channel and the manual fulfillment provider. No products, no other regions
// or currencies. Every step is find-or-create, so running it twice (or on a
// database that already has some of it) changes nothing.
//
// Region payment providers: registered crypto only with exact
// CRYPTO_PAYMENTS_ENABLED=true; the system provider needs an explicit local
// ALLOW_TEST_PAYMENT_PROVIDER=true opt-in and is never allowed in production.
export async function bootstrapStore(
  container: MedusaContainer,
  options: { env?: Record<string, string | undefined> } = {}
): Promise<BootstrapSummary> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const created: string[] = []

  // Sales channel -------------------------------------------------------------
  const { data: channels } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name"],
    filters: { name: DEFAULT_SALES_CHANNEL_NAME },
  })
  let salesChannelId = channels[0]?.id as string | undefined
  if (!salesChannelId) {
    const {
      result: [channel],
    } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          {
            name: DEFAULT_SALES_CHANNEL_NAME,
            description: "Rapid Fire online store",
          },
        ],
      },
    })
    salesChannelId = channel.id
    created.push("sales channel")
  }

  // Store (USD only) --------------------------------------------------------------
  const { data: stores } = await query.graph({
    entity: "store",
    fields: [
      "id",
      "name",
      "default_sales_channel_id",
      "supported_currencies.currency_code",
    ],
  })
  let store = stores[0]
  if (!store) {
    const {
      result: [made],
    } = await createStoresWorkflow(container).run({
      input: {
        stores: [
          {
            name: STORE_NAME,
            supported_currencies: [
              { currency_code: CURRENCY_CODE, is_default: true },
            ],
            default_sales_channel_id: salesChannelId,
          },
        ],
      },
    })
    store = {
      id: made.id,
      name: made.name,
      default_sales_channel_id: salesChannelId,
      supported_currencies: [{ currency_code: CURRENCY_CODE }],
    } as typeof store
    created.push("store")
  } else {
    // Medusa's own defaults loader creates a "Medusa Store" with EUR + USD on
    // app boot when no store exists yet (e.g. migrations ran with
    // --skip-scripts): normalise it to the Rapid Fire store.
    const codes = (store.supported_currencies ?? []).map(
      (c: any) => c.currency_code as string
    )
    const update: Record<string, unknown> = {}
    if (store.name !== STORE_NAME) {
      update.name = STORE_NAME
    }
    if (codes.length !== 1 || codes[0] !== CURRENCY_CODE) {
      update.supported_currencies = [
        { currency_code: CURRENCY_CODE, is_default: true },
      ]
    }
    if (!store.default_sales_channel_id) {
      update.default_sales_channel_id = salesChannelId
    }
    if (Object.keys(update).length) {
      try {
        await updateStoresWorkflow(container).run({
          input: { selector: { id: store.id }, update },
        })
        created.push("store normalised")
      } catch (error) {
        logger.warn(
          `Could not normalise the existing store (${Object.keys(update).join(", ")}), probably a region still uses another currency: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }
  }

  // Publishable API key, linked to the default sales channel ------------------------
  const { data: keys } = await query.graph({
    entity: "api_key",
    fields: ["id", "title", "sales_channels.id"],
    filters: { type: "publishable", title: PUBLISHABLE_KEY_TITLE },
  })
  let key = keys[0] as { id: string; sales_channels?: Array<{ id: string }> }
  if (!key) {
    const {
      result: [made],
    } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          { title: PUBLISHABLE_KEY_TITLE, type: "publishable", created_by: "" },
        ],
      },
    })
    key = { id: made.id, sales_channels: [] }
    created.push("publishable API key")
  }
  if (!(key.sales_channels ?? []).some((c) => c.id === salesChannelId)) {
    await linkSalesChannelsToApiKeyWorkflow(container).run({
      input: { id: key.id, add: [salesChannelId] },
    })
  }

  // Warehouse, linked to the sales channel and the manual fulfillment provider ----------
  let warehouse = await findWarehouse(container)
  if (!warehouse) {
    const {
      result: [made],
    } = await createStockLocationsWorkflow(container).run({
      input: {
        locations: [
          {
            name: WAREHOUSE_NAME,
            address: { city: "", country_code: "US", address_1: "" },
          },
        ],
      },
    })
    warehouse = { id: made.id, name: made.name }
    created.push("warehouse")
  }
  const { data: warehouseLinks } = await query.graph({
    entity: "stock_location",
    fields: ["id", "fulfillment_providers.id", "sales_channels.id"],
    filters: { id: warehouse.id },
  })
  const linked = warehouseLinks[0] as any
  if (
    !(linked?.fulfillment_providers ?? []).some(
      (p: any) => p.id === "manual_manual"
    )
  ) {
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: warehouse.id },
      [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
    })
  }
  if (!(linked?.sales_channels ?? []).some((c: any) => c.id === salesChannelId)) {
    await linkSalesChannelsToStockLocationWorkflow(container).run({
      input: { id: warehouse.id, add: [salesChannelId] },
    })
  }

  // US region + tax region ----------------------------------------------------------------
  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id", "name", "countries.iso_2"],
  })
  let region: { id: string } | undefined = regions.find((r: any) =>
    r.countries?.some((c: any) => c?.iso_2 === STORE_COUNTRY)
  )
  if (!region) {
    const { data: registered } = await query.graph({
      entity: "payment_provider",
      fields: ["id"],
    })
    const hasCrypto = registered.some(
      (p: any) => p.id === CRYPTO_PAYMENT_PROVIDER_ID
    )
    if (!hasCrypto && isCryptoPaymentsEnabled(options.env)) {
      logger.warn(
        `Payment provider ${CRYPTO_PAYMENT_PROVIDER_ID} is not registered; the region is created without it. Run src/scripts/enable-crypto-payment.ts after the first boot.`
      )
    }
    const {
      result: [made],
    } = await createRegionsWorkflow(container).run({
      input: {
        regions: [
          {
            name: REGION_NAME,
            currency_code: CURRENCY_CODE,
            countries: [STORE_COUNTRY],
            payment_providers: planRegionPaymentProviders({
              current: [],
              allowSystem: isSystemPaymentProviderAllowed(options.env),
              allowCrypto: isCryptoPaymentsEnabled(options.env),
              ensure: hasCrypto ? [CRYPTO_PAYMENT_PROVIDER_ID] : [],
            }),
          },
        ],
      },
    })
    region = { id: made.id }
    created.push("US region")
  }
  const { data: taxRegions } = await query.graph({
    entity: "tax_region",
    fields: ["id"],
    filters: { country_code: STORE_COUNTRY },
  })
  if (!taxRegions.length) {
    await createTaxRegionsWorkflow(container).run({
      input: [{ country_code: STORE_COUNTRY, provider_id: "tp_system" }],
    })
    created.push("US tax region")
  }

  logger.info(
    created.length
      ? `Store bootstrap created: ${created.join(", ")}`
      : "Store bootstrap: nothing to create"
  )
  return {
    store_id: store.id,
    sales_channel_id: salesChannelId,
    publishable_key_id: key.id,
    region_id: region!.id,
    warehouse_id: warehouse.id,
    created,
  }
}
