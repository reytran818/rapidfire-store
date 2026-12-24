import { withDataWriteLock } from "../lib/data-requests/writer-guard"
import { importRowIsErased } from "../lib/data-requests/erasure-state"
import { randomBytes } from "node:crypto"
import { ExecArgs, ICustomerModuleService, IAuthModuleService } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  BetterAuthAccount,
  BetterAuthUser,
  ConvexAddress,
  ConvexAddressFields,
  ConvexRewardTier,
  ConvexStaff,
  ConvexUser,
  ConvexUserRewards,
  ConflictReason,
  ImportCustomerRow,
  buildCustomerInternalData,
  buildCustomerMetadata,
  msToIso,
  normalizeEmail,
  openConvexExport,
  resolveImportedCustomer,
  splitName,
  toCountryCode,
  writeImportReport,
} from "../lib/convex-export"
import { LOYALTY_MODULE } from "../modules/loyalty"
import { dollarsToCents } from "../modules/loyalty/lib/math"
import type LoyaltyModuleService from "../modules/loyalty/service"

// Imports Convex users (and their addresses and reward balances) as Medusa
// customers with a loyalty account.
//
// Idempotent, and it never merges with accounts it did not create. Medusa does
// not verify email addresses, so a native account or auth identity with the
// same email proves nothing about who owns it. Rules:
//   - a user imported before is recognised ONLY through the loyalty account
//     whose legacy_user_id matches (customers can edit their own metadata, so a
//     metadata.legacy_user_id match is ignored: a native customer cannot make a
//     Convex user be skipped by writing that id into their metadata);
//   - an existing customer account with the same email that the import did not
//     create is a CONFLICT: the user is skipped, counted, and listed (ids only)
//     in a report file outside the repository;
//   - an existing emailpass identity for the email that the import did not
//     create is likewise a conflict; no identity is ever linked or modified;
//   - a customer created in this run and not completed is deleted again.
// Addresses are matched by metadata.legacy_address_id, loyalty accounts by
// customer, the opening balance is written once. Re-running never changes an
// existing customer's profile, addresses or balance.
//
// Every imported customer gets an emailpass auth identity with an unusable
// random password (32+ random bytes, never stored or logged) so the customer
// can "claim" the account through Medusa's reset-password flow.
//
// Customer metadata is whitelisted (buildCustomerMetadata): it is readable by
// the customer through the store API. Staff-only context lives in the loyalty
// account's metadata.legacy_internal.
//
// Staff users (convex/staff) are skipped and listed separately by id.
//
// Output contains ids and counts only, never names, emails or phones.
//
// Usage:
//   CONVEX_EXPORT_PATH=/path/to/export.zip \
//     npx medusa exec ./src/scripts/import-convex-customers.ts

const LEGACY_SOURCE = "convex"

// legacy Convex user id -> the existing customer the import created for it.
// The ONLY source is the loyalty account (loyalty_account.legacy_user_id ->
// customer_id), which customers cannot edit. metadata.legacy_user_id is
// customer-writable, so a metadata-only match is ignored entirely: otherwise a
// native customer could claim a real Convex id and make that user be skipped
// (or shadow the genuine imported customer).
export function indexImportedCustomers(
  customers: ImportCustomerRow[],
  accountIdByLegacyUser: ReadonlyMap<string, string>
): Map<string, ImportCustomerRow> {
  const byId = new Map(customers.map((c) => [c.id, c]))
  const result = new Map<string, ImportCustomerRow>()
  for (const [legacyUserId, customerId] of accountIdByLegacyUser) {
    const customer = byId.get(customerId)
    if (customer) {
      result.set(legacyUserId, customer)
    }
  }
  return result
}

function mapAddress(
  a: ConvexAddressFields,
  legacyAddressId: string,
  isDefaultShipping: boolean,
  isDefaultBilling: boolean
) {
  return {
    address_name: a.bio ?? null,
    first_name: a.firstName,
    last_name: a.lastName,
    company: a.company ?? null,
    address_1: a.addressLine1,
    address_2: a.addressLine2 ?? null,
    city: a.city,
    province: a.state,
    postal_code: a.zipCode,
    country_code: toCountryCode(a.country),
    phone: a.phone ?? null,
    is_default_shipping: isDefaultShipping,
    is_default_billing: isDefaultBilling,
    metadata: {
      legacy_address_id: legacyAddressId,
      legacy_address_type: a.type,
      ...(a.telegram ? { telegram: a.telegram } : {}),
      ...(a.signal ? { signal: a.signal } : {}),
    },
  }
}

export default async function importConvexCustomers({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const customerModule: ICustomerModuleService = container.resolve(Modules.CUSTOMER)
  const authModule: IAuthModuleService = container.resolve(Modules.AUTH)
  const loyalty: LoyaltyModuleService = container.resolve(LOYALTY_MODULE)

  const exp = await openConvexExport()
  logger.info(`Convex export: ${exp.source}`)

  // --- staff (not customers) ------------------------------------------------
  const staff = await exp.readAll<ConvexStaff>("staff")
  const liveStaff = staff.filter((s) => !s.deletedAt)
  const staffUserIds = new Set(liveStaff.map((s) => s.userId).filter(Boolean))
  const staffEmails = new Set(
    liveStaff.map((s) => normalizeEmail(s.email)).filter(Boolean)
  )

  // --- lookups --------------------------------------------------------------
  const tiers = new Map(
    (await exp.readAll<ConvexRewardTier>("rewardTiers")).map((t) => [t._id, t])
  )
  const rewardsByUser = new Map<string, ConvexUserRewards>()
  for (const r of await exp.readAll<ConvexUserRewards>("userRewards")) {
    rewardsByUser.set(r.userId, r)
  }
  const addressesByUser = new Map<string, ConvexAddress[]>()
  for (const a of await exp.readAll<ConvexAddress>("addresses")) {
    const list = addressesByUser.get(a.userId) ?? []
    list.push(a)
    addressesByUser.set(a.userId, list)
  }

  // Better Auth sign-in providers per email (informational only).
  const providersByEmail = new Map<string, Set<string>>()
  if (exp.has("user", "betterAuth") && exp.has("account", "betterAuth")) {
    const baUsers = new Map(
      (await exp.readAll<BetterAuthUser>("user", "betterAuth")).map((u) => [u._id, u])
    )
    for (const acc of await exp.readAll<BetterAuthAccount>("account", "betterAuth")) {
      const email = normalizeEmail(baUsers.get(acc.userId)?.email)
      if (email) {
        const set = providersByEmail.get(email) ?? new Set<string>()
        set.add(acc.providerId)
        providersByEmail.set(email, set)
      }
    }
  }

  // --- existing medusa customers ---------------------------------------------
  const existing = (await customerModule.listCustomers(
    {},
    { select: ["id", "email", "has_account", "metadata"], take: null }
  )) as ImportCustomerRow[]
  const byAccountEmail = new Map<string, ImportCustomerRow>()
  for (const c of existing) {
    if (c.has_account) {
      byAccountEmail.set(normalizeEmail(c.email), c)
    }
  }
  // loyalty_account.legacy_user_id -> customer_id: the part of "created by the
  // import" that customers cannot forge through their own metadata.
  const accountIdByLegacyUser = new Map<string, string>()
  for (const a of await loyalty.listLoyaltyAccounts(
    {},
    { select: ["customer_id", "legacy_user_id"], take: null }
  )) {
    if (a.legacy_user_id) {
      accountIdByLegacyUser.set(a.legacy_user_id, a.customer_id)
    }
  }
  const byLegacyId = indexImportedCustomers(existing, accountIdByLegacyUser)
  // emailpass identities by email -> auth identity id.
  const identityByEmail = new Map<string, string | null>()
  for (const i of await authModule.listProviderIdentities(
    { provider: "emailpass" },
    { select: ["entity_id", "auth_identity_id"], take: null }
  )) {
    identityByEmail.set(normalizeEmail(i.entity_id), i.auth_identity_id ?? null)
  }

  const stats = {
    users: 0,
    erasedSkipped: 0,
    staffSkipped: [] as string[],
    noEmail: [] as string[],
    created: 0,
    existing: 0,
    conflicts: [] as Array<{
      legacy_user_id: string
      reason: ConflictReason | "identity_not_linked"
      existing_customer_id: string | null
    }>,
    addressesCreated: 0,
    addressesHidden: 0,
    loyaltyCreated: 0,
    loyaltyExisting: 0,
    ledgerEntries: 0,
    linksCreated: 0,
    identitiesCreated: 0,
    identitiesExisting: 0,
    testers: 0,
    seenEmails: new Set<string>(),
    duplicateEmailUsers: [] as string[],
  }
  const claimProviders = new Map<string, number>()
  const importedUserIds = new Set<string>()

  for await (const user of exp.stream<ConvexUser>("users")) {
    await withDataWriteLock(container, async () => {
      stats.users += 1
      const email = normalizeEmail(user.email)

      if (staffUserIds.has(user._id) || (email && staffEmails.has(email))) {
        stats.staffSkipped.push(user._id)
        return
      }
      if (!email) {
        stats.noEmail.push(user._id)
        return
      }
      if (stats.seenEmails.has(email)) {
        stats.duplicateEmailUsers.push(user._id)
        return
      }
      stats.seenEmails.add(email)

      if (await importRowIsErased(container, { legacy_user_id: user._id, email })) {
        stats.erasedSkipped += 1
        return
      }
      // --- customer (never adopt) ----------------------------------------------
      const resolution = resolveImportedCustomer({
        legacyUserId: user._id,
        customerByLegacyUser: byLegacyId.get(user._id),
        accountByEmail: byAccountEmail.get(email),
        accountIdByLegacyUser,
        emailHasAuthIdentity: identityByEmail.has(email),
      })
      if (resolution.action === "skip") {
        stats.conflicts.push({
          legacy_user_id: user._id,
          reason: resolution.reason,
          existing_customer_id: resolution.existing_customer_id ?? null,
        })
        return
      }
      importedUserIds.add(user._id)
      if (user.isTester) {
        stats.testers += 1
      }

      let customer: ImportCustomerRow
      let createdThisRun = false
      if (resolution.action === "reuse") {
        customer = resolution.customer
        stats.existing += 1
      } else {
        const { first_name, last_name } = splitName(user.name)
        const metadata = buildCustomerMetadata(user, LEGACY_SOURCE)
        const created = await customerModule.createCustomers({
          email,
          first_name,
          last_name,
          phone: user.contact?.phone,
          has_account: true,
          metadata,
        })
        customer = { id: created.id, email, has_account: true, metadata }
        createdThisRun = true
        stats.created += 1
      }

      let identityCreatedId: string | undefined
      try {
        // --- addresses ---------------------------------------------------------
        const table = addressesByUser.get(user._id) ?? []
        const legacyArray: Array<{ key: string; fields: ConvexAddressFields }> = (
          user.addresses ?? []
        ).map((a) => ({ key: `${user._id}:${a.id}`, fields: a }))
        const candidates = (
          table.length
            ? table.map((a) => ({ key: a._id, fields: a as ConvexAddressFields, doc: a }))
            : legacyArray.map((a) => ({ ...a, doc: undefined }))
        ).filter((c) => {
          if (c.fields.visible === false) {
            stats.addressesHidden += 1
            return false
          }
          return true
        })

        if (candidates.length) {
          const existingAddresses = await customerModule.listCustomerAddresses(
            { customer_id: customer.id },
            { select: ["id", "metadata", "is_default_shipping", "is_default_billing"] }
          )
          const knownKeys = new Set(
            existingAddresses.map((a) => a.metadata?.legacy_address_id)
          )
          let hasDefaultShipping = existingAddresses.some((a) => a.is_default_shipping)
          let hasDefaultBilling = existingAddresses.some((a) => a.is_default_billing)

          const isShip = (t: string) => t === "shipping" || t === "both"
          const isBill = (t: string) => t === "billing" || t === "both"
          const matchesId = (c: (typeof candidates)[number], id?: string | null) =>
            !!id && (c.key === id || c.fields.id === id)

          const defaultShip =
            candidates.find((c) => matchesId(c, user.defaultShippingAddressId)) ??
            candidates.find((c) => c.fields.isDefault && isShip(c.fields.type))
          const defaultBill =
            candidates.find((c) => matchesId(c, user.defaultBillingAddressId)) ??
            candidates.find((c) => c.fields.isDefault && isBill(c.fields.type))

          const toCreate: Array<
            ReturnType<typeof mapAddress> & { customer_id: string }
          > = []
          for (const c of candidates) {
            if (knownKeys.has(c.key)) {
              continue
            }
            const wantShip = c === defaultShip && !hasDefaultShipping
            const wantBill = c === defaultBill && !hasDefaultBilling
            if (wantShip) hasDefaultShipping = true
            if (wantBill) hasDefaultBilling = true
            toCreate.push({
              customer_id: customer.id,
              ...mapAddress(c.fields, c.key, wantShip, wantBill),
            })
          }
          if (toCreate.length) {
            await customerModule.createCustomerAddresses(toCreate)
            stats.addressesCreated += toCreate.length
          }
        }

        // --- loyalty account ---------------------------------------------------
        const rewards = rewardsByUser.get(user._id)
        const tierName = rewards?.currentTierId
          ? (tiers.get(rewards.currentTierId)?.name ?? null)
          : null
        const { account, created: accountCreated } = await loyalty.getOrCreate({
          customer_id: customer.id,
          legacy_user_id: user._id,
          tier: tierName,
          metadata: {
            legacy_rewards: rewards
              ? {
                  rewards_id: rewards._id,
                  lifetime_spending_cents: rewards.lifetimeSpendingCents,
                  total_orders: rewards.totalOrders,
                  total_points: rewards.totalPoints ?? null,
                  redeemed_points: rewards.redeemedPoints ?? null,
                  is_vip: rewards.isVIP ?? false,
                  free_shipping_override: rewards.freeShippingOverride ?? false,
                  last_payment_at: msToIso(rewards.lastPaymentDate) ?? null,
                  updated_at: msToIso(rewards.updatedAt) ?? null,
                }
              : null,
            // Staff-only context. Lives here (not on the customer) because the
            // customer can read their own customer metadata through the store API.
            legacy_internal: {
              ...buildCustomerInternalData(user),
              notes: user.notes ?? null,
              account_status: user.accountStatus ?? null,
              is_tester: user.isTester ?? false,
              wholesale: user.wholesale ?? false,
              vip_notes: rewards?.vipNotes ?? null,
              membership_id_check: user.membershipIdCheck ?? null,
              has_replied_to_support: user.hasRepliedToSupport ?? false,
            },
          },
        })
        accountIdByLegacyUser.set(user._id, customer.id)
        byLegacyId.set(user._id, customer)
        byAccountEmail.set(email, customer)

        if (accountCreated) {
          stats.loyaltyCreated += 1
          // Convex keeps one dollar-equivalent balance (availablePoints,
          // 1 point = $1). store_credit_cents is canonical; points derive from it.
          const available = Math.max(0, rewards?.availablePoints ?? 0)
          const credit = dollarsToCents(available)
          if (credit > 0) {
            await loyalty.adjust({
              account_id: account.id,
              delta_credit_cents: credit,
              reason: "legacy_import",
              legacy_ref: rewards?._id ?? null,
              metadata: {
                source: "convex.userRewards.availablePoints",
                available_points: available,
              },
            })
            stats.ledgerEntries += 1
          }
        } else {
          stats.loyaltyExisting += 1
        }

        // The link row is created whenever it is missing (also repairs a partial run).
        const {
          data: [linked],
        } = await query.graph({
          entity: "customer",
          fields: ["id", "loyalty_account.id"],
          filters: { id: customer.id },
        })
        if (!linked?.loyalty_account) {
          await link.create({
            [Modules.CUSTOMER]: { customer_id: customer.id },
            [LOYALTY_MODULE]: { loyalty_account_id: account.id },
          })
          stats.linksCreated += 1
        }

        // --- claimable auth identity -------------------------------------------
        // Only ever created here, for a customer created by this import. An
        // identity that already exists is checked, never linked or changed.
        const existingIdentityId = identityByEmail.get(email)
        if (identityByEmail.has(email)) {
          const authIdentity = existingIdentityId
            ? await authModule.retrieveAuthIdentity(existingIdentityId)
            : null
          if (authIdentity?.app_metadata?.customer_id === customer.id) {
            stats.identitiesExisting += 1
          } else {
            stats.conflicts.push({
              legacy_user_id: user._id,
              reason: "identity_not_linked",
              existing_customer_id: customer.id,
            })
          }
        } else {
          // Random password nobody ever sees: 48 bytes, hashed by the emailpass
          // provider, dropped when this iteration ends.
          const registered = await authModule.register("emailpass", {
            body: { email, password: randomBytes(48).toString("base64") },
            url: "",
            headers: {},
            query: {},
            protocol: "",
          })
          if (!registered.success || !registered.authIdentity) {
            throw new MedusaError(
              MedusaError.Types.UNEXPECTED_STATE,
              `Could not create auth identity for customer ${customer.id}: ${registered.error ?? "unknown error"}`
            )
          }
          identityCreatedId = registered.authIdentity.id
          await authModule.updateAuthIdentities({
            id: identityCreatedId,
            app_metadata: { customer_id: customer.id },
          })
          identityByEmail.set(email, identityCreatedId)
          stats.identitiesCreated += 1
          const providers = providersByEmail.get(email)
          const label = providers?.size ? [...providers].sort().join("+") : "unknown"
          claimProviders.set(label, (claimProviders.get(label) ?? 0) + 1)
        }
      } catch (error) {
        // Leave nothing half-made that a later run could mistake for foreign data.
        if (identityCreatedId) {
          await authModule.deleteAuthIdentities([identityCreatedId]).catch(() => undefined)
          identityByEmail.delete(email)
        }
        if (createdThisRun) {
          const accounts = await loyalty
            .listLoyaltyAccounts({ customer_id: customer.id }, { select: ["id"] })
            .catch(() => [])
          for (const a of accounts) {
            const entries = await loyalty
              .listLoyaltyLedgerEntries({ account_id: a.id }, { select: ["id"], take: null })
              .catch(() => [])
            await loyalty.deleteLoyaltyLedgerEntries(entries.map((e) => e.id)).catch(() => undefined)
          }
          await loyalty.deleteLoyaltyAccounts(accounts.map((a) => a.id)).catch(() => undefined)
          await customerModule.deleteCustomers([customer.id]).catch(() => undefined)
          byLegacyId.delete(user._id)
          byAccountEmail.delete(email)
          accountIdByLegacyUser.delete(user._id)
        }
        throw error
      }
    })
  }

  const orphanRewards = [...rewardsByUser.keys()].filter(
    (userId) => !importedUserIds.has(userId) && !staffUserIds.has(userId)
  )
  const guestCount = exp.has("guests") ? await exp.count("guests") : 0

  const conflictFile = writeImportReport(
    "import-convex-customers.conflicts.json",
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        note: "ids only; conflicting records were NOT imported or merged",
        conflicts: stats.conflicts,
      },
      null,
      2
    ) + "\n"
  )

  logger.info("--- import-convex-customers summary ---")
  logger.info(`erased import records skipped: ${stats.erasedSkipped}`)
  logger.info(`users in export:        ${stats.users}`)
  logger.info(
    `customers:              ${stats.created} created, ${stats.existing} already imported`
  )
  logger.info(
    `addresses:              ${stats.addressesCreated} created, ` +
      `${stats.addressesHidden} skipped (visible=false)`
  )
  logger.info(
    `loyalty accounts:       ${stats.loyaltyCreated} created, ${stats.loyaltyExisting} existing ` +
      `(${stats.ledgerEntries} opening-balance ledger entries, ${stats.linksCreated} links)`
  )
  logger.info(
    `auth identities:        ${stats.identitiesCreated} created, ${stats.identitiesExisting} already present`
  )
  logger.info(
    `CLAIM REQUIRED:         ${stats.identitiesCreated} customers got an unusable-password identity ` +
      `this run and must claim their account via reset-password`
  )
  if (claimProviders.size) {
    logger.info(
      "  prior sign-in method of identities created this run: " +
        [...claimProviders.entries()].map(([k, v]) => `${k}=${v}`).join(", ")
    )
  }
  const byReason = new Map<string, number>()
  for (const c of stats.conflicts) {
    byReason.set(c.reason, (byReason.get(c.reason) ?? 0) + 1)
  }
  if (stats.conflicts.length) {
    logger.warn(
      `CONFLICTS:              ${stats.conflicts.length} not imported or not linked ` +
        `(${[...byReason.entries()].map(([k, v]) => `${k}=${v}`).join(", ")}); ` +
        `an existing account or identity with the same email was NOT adopted. Ids in ${conflictFile}`
    )
  } else {
    logger.info(`conflicts:              0 (report: ${conflictFile})`)
  }
  logger.info(
    `staff users skipped:    ${stats.staffSkipped.length}` +
      (stats.staffSkipped.length ? ` (ids: ${stats.staffSkipped.join(", ")})` : "")
  )
  if (stats.noEmail.length) {
    logger.warn(`users without email skipped: ${stats.noEmail.length}`)
  }
  if (stats.duplicateEmailUsers.length) {
    logger.warn(
      `users skipped for a duplicate email: ${stats.duplicateEmailUsers.length} (ids: ${stats.duplicateEmailUsers.join(", ")})`
    )
  }
  if (stats.testers) {
    logger.info(`tester accounts imported (flagged in loyalty metadata): ${stats.testers}`)
  }
  if (orphanRewards.length) {
    logger.warn(`userRewards rows without an imported user: ${orphanRewards.length}`)
  }
  logger.info(
    `guests table:           ${guestCount} visitor profiles not imported ` +
      `(guest customers are created from orders by import-convex-orders)`
  )
}
