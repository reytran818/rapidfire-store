import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { updateRegionsWorkflow } from "@medusajs/medusa/core-flows"

import { CRYPTO_PAYMENT_PROVIDER_ID, isCryptoPaymentsEnabled } from "./crypto-payments"

export const SYSTEM_PAYMENT_PROVIDER_ID = "pp_system_default"
export { CRYPTO_PAYMENT_PROVIDER_ID } from "./crypto-payments"

// The country whose region carries the store's payment providers.
export const STORE_COUNTRY = "us"

// `pp_system_default` always authorizes. It exists for local checkout tests
// only: any box reachable by customers (production OR a public staging host)
// must never offer it, or anyone could complete a free order through the API.
// So the default is DENY: it is allowed only when ALLOW_TEST_PAYMENT_PROVIDER
// is exactly "true" AND NODE_ENV is not "production". Set the flag in a local
// apps/backend/.env only; never in a server env file.
export function isSystemPaymentProviderAllowed(
  env: Record<string, string | undefined> = process.env
): boolean {
  return (
    env.ALLOW_TEST_PAYMENT_PROVIDER === "true" && env.NODE_ENV !== "production"
  )
}

// Throws when a cart's payment collection holds a system-provider session and
// the system provider is not explicitly allowed. Used by the
// completeCartWorkflow validate hook as a second guard behind the region
// configuration.
export function assertNoSystemPaymentInProduction(
  cart: {
    payment_collection?: {
      payment_sessions?: Array<{ provider_id?: string | null } | null> | null
    } | null
  },
  env: Record<string, string | undefined> = process.env
): void {
  if (isSystemPaymentProviderAllowed(env)) {
    return
  }
  const sessions = cart.payment_collection?.payment_sessions ?? []
  if (sessions.some((s) => s?.provider_id === SYSTEM_PAYMENT_PROVIDER_ID)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "This payment method is not available",
      "shopper_refusal"
    )
  }
}

// The providers a region should have, given the ones it has now.
//  - system provider not allowed (the default): it is removed and never added;
//  - allowed (explicit local opt-in): it is kept / added for checkout tests;
//  - crypto is removed and never added unless explicitly enabled;
//  - every other id in `ensure` that is registered is added.
// Other providers (OctoSwitch, ...) are never touched. Order is stable.
export function planRegionPaymentProviders(input: {
  current: string[]
  allowSystem: boolean
  allowCrypto?: boolean
  ensure?: string[]
}): string[] {
  const allowCrypto = input.allowCrypto ?? isCryptoPaymentsEnabled()
  const allowed = (id: string) =>
    (input.allowSystem || id !== SYSTEM_PAYMENT_PROVIDER_ID) &&
    (allowCrypto || id !== CRYPTO_PAYMENT_PROVIDER_ID)
  const next = input.current.filter(allowed)
  for (const id of input.ensure ?? []) {
    if (allowed(id) && !next.includes(id)) {
      next.push(id)
    }
  }
  if (input.allowSystem && !next.includes(SYSTEM_PAYMENT_PROVIDER_ID)) {
    next.push(SYSTEM_PAYMENT_PROVIDER_ID)
  }
  return next
}

export type SyncRegionProvidersResult = {
  regionId: string
  regionName: string
  before: string[]
  after: string[]
  changed: boolean
  missing: string[]
}

// Idempotently applies planRegionPaymentProviders to the region that contains
// STORE_COUNTRY and removes disabled crypto from every other region. `ensure` ids that are not registered as payment providers are
// skipped and reported in `missing` (e.g. crypto before the module is wired).
export async function syncRegionPaymentProviders(
  container: MedusaContainer,
  options: { ensure?: string[]; env?: Record<string, string | undefined> } = {}
): Promise<SyncRegionProvidersResult> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: registered } = await query.graph({
    entity: "payment_provider",
    fields: ["id"],
  })
  const registeredIds = new Set(registered.map((p: any) => p.id as string))
  const allowCrypto = isCryptoPaymentsEnabled(options.env)
  const wanted = (options.ensure ?? []).filter((id) => allowCrypto || id !== CRYPTO_PAYMENT_PROVIDER_ID)
  const missing = wanted.filter((id) => !registeredIds.has(id))

  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id", "name", "countries.iso_2", "payment_providers.id"],
  })
  const region = regions.find((r: any) =>
    r.countries?.some((c: any) => c?.iso_2 === STORE_COUNTRY)
  )
  if (!region) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `No region contains the country ${STORE_COUNTRY}; run medusa db:migrate (the bootstrap migration creates it)`
    )
  }

  let result: SyncRegionProvidersResult | undefined
  for (const candidate of regions) {
    // Enabling keeps the existing US-only setup behavior. Disabling also repairs every other region.
    if (candidate.id !== region.id && allowCrypto) continue
    const before = (candidate.payment_providers ?? [])
      .map((p: any) => p?.id as string | undefined)
      .filter((id: string | undefined): id is string => Boolean(id))
    const after = planRegionPaymentProviders({
      current: before,
      allowSystem: candidate.id === region.id
        ? isSystemPaymentProviderAllowed(options.env)
        : before.includes(SYSTEM_PAYMENT_PROVIDER_ID),
      allowCrypto,
      ensure: candidate.id === region.id ? wanted.filter((id) => registeredIds.has(id)) : [],
    })
    const changed = after.length !== before.length || after.some((id) => !before.includes(id))
    if (changed) {
      await updateRegionsWorkflow(container).run({
        input: { selector: { id: candidate.id }, update: { payment_providers: after } },
      })
    }
    if (candidate.id === region.id) {
      result = { regionId: candidate.id, regionName: candidate.name, before, after, changed, missing }
    }
  }
  return result!
}
