import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import type { Readable } from "node:stream"
import { MedusaError } from "@medusajs/framework/utils"
import yauzl from "yauzl"

// Reader for `npx convex export` snapshots. An export is a zip (or the same
// layout unzipped into a directory) holding one `<table>/documents.jsonl` per
// table, one JSON document per line. Tables that belong to a Convex component
// (for example the Better Auth tables) live under `_components/<component>/`.
//
// Usage:
//   const exp = await openConvexExport()          // CONVEX_EXPORT_PATH
//   for await (const user of exp.stream<ConvexUser>("users")) { ... }
//   const orders = await exp.readAll<ConvexOrder>("orders")

export const CONVEX_EXPORT_ENV = "CONVEX_EXPORT_PATH"

// ---------------------------------------------------------------------------
// Document types, mirrored by hand from previous-app/convex/**/d.ts
// (only the fields the Medusa importers read).
// ---------------------------------------------------------------------------

export type ConvexDoc = {
  _id: string
  // Creation time in milliseconds since the epoch (a float).
  _creationTime: number
}

export type ConvexAddressFields = {
  id: string
  bio?: string
  type: "shipping" | "billing" | "both"
  firstName: string
  lastName: string
  company?: string
  addressLine1: string
  addressLine2?: string
  city: string
  state: string
  zipCode: string
  country: string
  phone?: string
  isDefault?: boolean
  visible?: boolean
  telegram?: string
  signal?: string
}

export type ConvexAddress = ConvexDoc &
  ConvexAddressFields & {
    userId: string
    createdAt?: number
    updatedAt?: number
  }

export type ConvexUser = ConvexDoc & {
  email: string
  name: string
  firebaseId?: string
  fid?: string
  tokenIdentifier?: string
  bio?: string
  photoUrl?: string
  hasPassword?: boolean
  contact?: {
    phone?: string
    alternateEmail?: string
    preferredContactMethod?: "email" | "phone" | "sms"
  }
  addresses?: ConvexAddressFields[]
  defaultShippingAddressId?: string | null
  defaultBillingAddressId?: string | null
  socialMedia?: Record<string, string | undefined>
  dateOfBirth?: string
  gender?: string
  preferences?: Record<string, unknown>
  cashAppUsername?: string
  country?: string
  countryCode?: string
  city?: string
  accountType?: "personal" | "business"
  isActive?: boolean
  lastActiveAt?: number
  hasRepliedToSupport?: boolean
  createdAt?: number
  updatedAt?: number
  notes?: string
  accountStatus?: string
  wholesale?: boolean
  isTester?: boolean
  membershipTier?: "free" | "plus" | "paid"
  membershipBillingCadence?: "monthly" | "yearly"
  membershipExpiry?: number
  activePerks?: string[]
  valmarRecurringId?: string
  membershipPaymentStatus?: "current" | "past_due"
  membershipCancelledAt?: number
  guestHsaBalanceCents?: number
  guestMembershipCardId?: string
  guestMembershipPurchasedAt?: number
  ageConfirmedAt?: number
  legalName?: string
  membershipContact?: Record<string, unknown>
  membershipIdCheck?: Record<string, unknown>
  guestMembershipPaymentStatus?: "current" | "past_due"
}

export type ConvexStaff = ConvexDoc & {
  email?: string
  name?: string
  position: string
  division?: string
  role?: string
  isTester?: boolean
  active: boolean
  userId?: string
  createdAt: number
  deletedAt?: number
}

export type ConvexRewardTier = ConvexDoc & {
  name: string
  level: number
  discountPercentage: number
  active: boolean
  isDefault?: boolean
}

export type ConvexUserRewards = ConvexDoc & {
  userId: string
  currentTierId?: string
  lifetimeSpendingCents: number
  totalOrders: number
  totalPoints?: number
  availablePoints?: number
  redeemedPoints?: number
  isVIP?: boolean
  vipNotes?: string
  freeShippingOverride?: boolean
  lastPaymentDate?: number
  lastPointsEditedAt?: number
  lastPointsEditedBy?: string
  createdAt: number
  updatedAt: number
}

export type ConvexCoupon = ConvexDoc & {
  code: string
  name: string
  description?: string
  enabled: boolean
  discountType: "percentage" | "fixed_amount"
  // Percentage points for `percentage`, cents for `fixed_amount`.
  discountValue: number
  minimumSubtotalCents?: number
  maximumDiscountCents?: number
  startsAt?: number
  expiresAt?: number
  usageLimit?: number
  perUserLimit?: number
  stackable?: boolean
  notes?: string
  timesRedeemed: number
  createdAt: number
  updatedAt: number
}

export type ConvexDeal = ConvexDoc & {
  id: string
  title: string
  description: string
  enabled: boolean
  order: number
}

export type ConvexOrderItem = {
  productId: string
  productName: string
  productSlug: string
  productImage: string
  quantity: number
  denomination?: number
  unitPriceCents: number
  totalPriceCents: number
  category?: string
  categorySlug?: string
  brand?: string | string[]
  tier?: string
  weight?: string
  unitCount?: number
  dealId?: string
}

export type ConvexPaymentMethod =
  | "cards"
  | "crypto_transfer"
  | "crypto_commerce"
  | "cash_app"
  | "octoswitch"

export type ConvexPaymentStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "refunded"
  | "partially_refunded"

export type ConvexOrderStatus =
  | "pending_payment"
  | "order_processing"
  | "awaiting_courier_pickup"
  | "shipped"
  | "delivered"
  | "resend"
  | "cancelled"

export type ConvexPayment = {
  method: ConvexPaymentMethod
  status: ConvexPaymentStatus
  transactionId?: string
  paymentIntentId?: string
  asset?: string
  chain?: string
  nativeValue?: number
  usdValue?: number
  paidAt?: number
  updatedBy?: string
  refundedAt?: number
  refundAmountCents?: number
  gatewayId?: string
  gateway?: Record<string, unknown>
  tx?: Record<string, unknown>
}

export type ConvexOrder = ConvexDoc & {
  userId: string | null
  chatUserId?: string
  orderNumber: string
  uuid?: string
  orderStatus: ConvexOrderStatus
  items: ConvexOrderItem[]
  subtotalCents: number
  taxCents: number
  shippingCents: number
  processingFeeCents?: number
  discountCents?: number
  couponId?: string
  couponCode?: string
  couponDiscountCents?: number
  paymentMethodDiscountCents?: number
  totalCents: number
  cryptoFeeCents?: number
  totalWithCryptoFeeCents?: number
  paidAmountCents?: number
  outstandingBalanceCents?: number
  shippingAddress: ConvexAddressFields
  billingAddress?: ConvexAddressFields
  contactEmail: string
  contactPhone?: string
  payment: ConvexPayment
  shipping?: {
    method?: "standard" | "express" | "overnight" | "pickup"
    carrier?: string
    trackingNumber?: string
    estimatedDelivery?: number
    shippedAt?: number
    deliveredAt?: number
  }
  customerNotes?: string
  internalNotes?: string
  remarks?: string
  repFollowUpRequired?: boolean
  repFollowUpReason?: string
  pointsEarned?: number
  pointsMultiplier?: number
  storeCreditCents?: number
  redeemedStoreCreditCents?: number
  cryptoVerification?: Record<string, unknown>
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
  utmTerm?: string
  utmContent?: string
  createdAt?: number
  updatedAt?: number
  cancelledAt?: number
  courier?: string
  courierAccountId?: string
  archivedAt?: number
}

// Better Auth component tables (convex/betterAuth). Only what we read.
export type BetterAuthUser = ConvexDoc & {
  email: string
  name?: string
  emailVerified?: boolean
}

export type BetterAuthAccount = ConvexDoc & {
  userId: string
  providerId: string
  accountId?: string
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

export interface ConvexExport {
  readonly source: string
  /** Every table found in the export, as `component/table` or `table`. */
  tables(): string[]
  has(table: string, component?: string): boolean
  /** Streams the table's documents one at a time. Missing table: empty. */
  stream<T = ConvexDoc>(table: string, component?: string): AsyncGenerator<T>
  readAll<T = ConvexDoc>(table: string, component?: string): Promise<T[]>
  count(table: string, component?: string): Promise<number>
}

const DOCUMENTS_FILE = /^(?:.*?\/)??(?:_components\/([^/]+)\/)?([^/]+)\/documents\.jsonl$/

function tableKey(table: string, component?: string): string {
  return component ? `${component}/${table}` : table
}

function parseEntryPath(
  entryPath: string
): { component?: string; table: string } | null {
  const match = DOCUMENTS_FILE.exec(entryPath.replace(/\\/g, "/"))
  if (!match) {
    return null
  }
  // `_components` and `_tables` style folders are not user tables.
  if (match[2] === "_components") {
    return null
  }
  return { component: match[1], table: match[2] }
}

async function* jsonlDocuments<T>(input: Readable): AsyncGenerator<T> {
  const lines = readline.createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const trimmed = line.trim()
      if (trimmed) {
        yield JSON.parse(trimmed) as T
      }
    }
  } finally {
    lines.close()
    input.destroy()
  }
}

type Locator = () => Promise<Readable>

class IndexedExport implements ConvexExport {
  constructor(
    readonly source: string,
    private readonly locators: Map<string, Locator>
  ) {}

  tables(): string[] {
    return [...this.locators.keys()].sort()
  }

  has(table: string, component?: string): boolean {
    return this.locators.has(tableKey(table, component))
  }

  async *stream<T = ConvexDoc>(
    table: string,
    component?: string
  ): AsyncGenerator<T> {
    const open = this.locators.get(tableKey(table, component))
    if (!open) {
      return
    }
    yield* jsonlDocuments<T>(await open())
  }

  async readAll<T = ConvexDoc>(table: string, component?: string): Promise<T[]> {
    const docs: T[] = []
    for await (const doc of this.stream<T>(table, component)) {
      docs.push(doc)
    }
    return docs
  }

  async count(table: string, component?: string): Promise<number> {
    let total = 0
    for await (const _doc of this.stream(table, component)) {
      total += 1
    }
    return total
  }
}

function indexDirectory(root: string): Map<string, Locator> {
  const locators = new Map<string, Locator>()
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.name === "documents.jsonl") {
        const parsed = parseEntryPath(path.relative(root, full))
        if (parsed) {
          locators.set(
            tableKey(parsed.table, parsed.component),
            async () => fs.createReadStream(full, { encoding: "utf8" })
          )
        }
      }
    }
  }
  walk(root)
  return locators
}

function indexZip(zipPath: string): Promise<Map<string, Locator>> {
  return new Promise((resolve, reject) => {
    // A zip's central directory is read once to find each table's entry; each
    // stream() then reopens the file and seeks straight to that entry.
    const locators = new Map<string, Locator>()
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        reject(err ?? new Error(`Could not open ${zipPath}`))
        return
      }
      zip.on("error", reject)
      zip.on("end", () => resolve(locators))
      zip.on("entry", (entry: yauzl.Entry) => {
        const parsed = parseEntryPath(entry.fileName)
        if (parsed) {
          const fileName = entry.fileName
          locators.set(
            tableKey(parsed.table, parsed.component),
            () => openZipEntry(zipPath, fileName)
          )
        }
        zip.readEntry()
      })
      zip.readEntry()
    })
  })
}

function openZipEntry(zipPath: string, fileName: string): Promise<Readable> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        reject(err ?? new Error(`Could not open ${zipPath}`))
        return
      }
      zip.on("error", reject)
      zip.on("entry", (entry: yauzl.Entry) => {
        if (entry.fileName !== fileName) {
          zip.readEntry()
          return
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            reject(streamErr ?? new Error(`Could not read ${fileName}`))
            return
          }
          stream.setEncoding("utf8")
          stream.on("close", () => zip.close())
          resolve(stream)
        })
      })
      zip.on("end", () =>
        reject(new Error(`${fileName} not found in ${zipPath}`))
      )
      zip.readEntry()
    })
  })
}

/**
 * Opens a Convex export. `exportPath` defaults to CONVEX_EXPORT_PATH and may be
 * a `.zip` or a directory holding the unzipped export.
 */
export async function openConvexExport(
  exportPath: string | undefined = process.env[CONVEX_EXPORT_ENV] ??
    process.env.CONVEX_EXPORT_DIR
): Promise<ConvexExport> {
  if (!exportPath) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Set ${CONVEX_EXPORT_ENV} (or CONVEX_EXPORT_DIR) to a Convex export (.zip or unzipped directory)`
    )
  }
  const resolved = path.resolve(exportPath)
  if (!fs.existsSync(resolved)) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Convex export not found: ${resolved}`
    )
  }

  const locators = fs.statSync(resolved).isDirectory()
    ? indexDirectory(resolved)
    : await indexZip(resolved)

  if (!locators.size) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `No <table>/documents.jsonl entries found in ${resolved}; is it a Convex export?`
    )
  }
  return new IndexedExport(resolved, locators)
}

// ---------------------------------------------------------------------------
// Shared helpers for the importers
// ---------------------------------------------------------------------------

export function msToDate(ms: number | undefined | null): Date | undefined {
  return typeof ms === "number" && Number.isFinite(ms) ? new Date(ms) : undefined
}

export function msToIso(ms: number | undefined | null): string | undefined {
  return msToDate(ms)?.toISOString()
}

export function normalizeEmail(email: string | undefined | null): string {
  return (email ?? "").trim().toLowerCase()
}

export function splitName(fullName: string | undefined | null): {
  first_name: string | undefined
  last_name: string | undefined
} {
  const name = (fullName ?? "").trim().replace(/\s+/g, " ")
  if (!name) {
    return { first_name: undefined, last_name: undefined }
  }
  const index = name.indexOf(" ")
  if (index === -1) {
    return { first_name: name, last_name: undefined }
  }
  return { first_name: name.slice(0, index), last_name: name.slice(index + 1) }
}

const COUNTRY_NAMES: Record<string, string> = {
  "united states": "us",
  "united states of america": "us",
  usa: "us",
  america: "us",
  canada: "ca",
  "united kingdom": "gb",
  uk: "gb",
  "great britain": "gb",
  mexico: "mx",
  australia: "au",
}

/** ISO 3166-1 alpha-2 lowercase, defaulting to "us" for the US-only store. */
export function toCountryCode(country: string | undefined | null): string {
  const value = (country ?? "").trim().toLowerCase()
  if (!value) {
    return "us"
  }
  if (/^[a-z]{2}$/.test(value)) {
    return value
  }
  return COUNTRY_NAMES[value] ?? "us"
}

/** Convex stores money as cents (possibly written as floats like 7000.0). */
export function centsToAmount(cents: number | undefined | null): number {
  return Math.round(cents ?? 0) / 100
}

// ---------------------------------------------------------------------------
// Import provenance: which customers the importer may reuse
// ---------------------------------------------------------------------------
//
// Medusa does not verify email addresses, so an account (or an auth identity)
// that already exists for an email proves nothing about who owns it. The
// importers therefore never adopt, link to or attach orders to anything they
// did not create themselves.
//
// "Created by the import" is NOT decided by customer.metadata alone: customers
// can edit their own metadata through the store API, so a forged
// `legacy_user_id` would otherwise make a native account look imported. The
// import also creates a loyalty account with the same `legacy_user_id` (a
// column customers cannot write); a customer counts as import-created only
// when both agree.

export type ImportCustomerRow = {
  id: string
  email: string
  has_account: boolean
  metadata: Record<string, unknown> | null
}

export type ConflictReason =
  // A customer account with this email exists and the import did not create it.
  | "native_account_with_email"
  // A customer carries this legacy_user_id but has no matching loyalty account
  // (forged marker or half-written import): not trusted.
  | "legacy_marker_unverified"
  // An emailpass identity exists for this email that the import did not create.
  | "auth_identity_with_email"

export type CustomerResolution =
  | { action: "reuse"; customer: ImportCustomerRow }
  | { action: "create" }
  | {
      action: "skip"
      reason: ConflictReason
      existing_customer_id?: string
    }

/**
 * `accountIdByLegacyUser` maps loyalty_account.legacy_user_id -> customer_id for
 * every loyalty account the import created.
 */
export function isImportCreatedAccount(
  customer: ImportCustomerRow | undefined | null,
  accountIdByLegacyUser: ReadonlyMap<string, string>
): boolean {
  if (!customer?.has_account) {
    return false
  }
  const legacy = customer.metadata?.legacy_user_id
  return (
    typeof legacy === "string" &&
    accountIdByLegacyUser.get(legacy) === customer.id
  )
}

/** Guest customers (has_account=false) created by import-convex-orders. */
export function isImportCreatedGuest(
  customer: ImportCustomerRow | undefined | null
): boolean {
  return (
    !!customer &&
    !customer.has_account &&
    customer.metadata?.legacy_source === "convex" &&
    customer.metadata?.legacy_guest === true
  )
}

/**
 * Decides what the customer import does with one Convex user.
 *  - reuse: the user was imported before (verified), nothing to adopt
 *  - create: nothing in Medusa uses this email, make a new customer
 *  - skip: anything else; the record is reported, never merged
 */
export function resolveImportedCustomer(input: {
  legacyUserId: string
  customerByLegacyUser: ImportCustomerRow | undefined
  accountByEmail: ImportCustomerRow | undefined
  accountIdByLegacyUser: ReadonlyMap<string, string>
  emailHasAuthIdentity: boolean
}): CustomerResolution {
  const { customerByLegacyUser, accountByEmail } = input
  if (customerByLegacyUser) {
    return isImportCreatedAccount(customerByLegacyUser, input.accountIdByLegacyUser)
      ? { action: "reuse", customer: customerByLegacyUser }
      : {
          action: "skip",
          reason: "legacy_marker_unverified",
          existing_customer_id: customerByLegacyUser.id,
        }
  }
  if (accountByEmail) {
    return {
      action: "skip",
      reason: "native_account_with_email",
      existing_customer_id: accountByEmail.id,
    }
  }
  if (input.emailHasAuthIdentity) {
    return { action: "skip", reason: "auth_identity_with_email" }
  }
  return { action: "create" }
}

/**
 * Picks the customer a historical order attaches to, or says why it must go to
 * a guest customer instead. Only import-created customers qualify.
 */
export function chooseOrderCustomer(input: {
  isStaffUser: boolean
  userId: string | null | undefined
  email: string
  accountByLegacyUser: ReadonlyMap<string, ImportCustomerRow>
  accountByEmail: ReadonlyMap<string, ImportCustomerRow>
  guestByEmail: ReadonlyMap<string, ImportCustomerRow>
  // Emails held by customers the import did not create.
  foreignAccountEmails: ReadonlySet<string>
  foreignGuestEmails: ReadonlySet<string>
}):
  | { kind: "account"; customer: ImportCustomerRow }
  | { kind: "guest"; customer: ImportCustomerRow }
  | { kind: "new_guest"; foreignAccountEmail: boolean }
  // A native guest customer already owns this email and the unique
  // (email, has_account) index forbids a second one: leave the order unowned.
  | { kind: "unattached" } {
  if (input.userId && !input.isStaffUser) {
    const byUser = input.accountByLegacyUser.get(input.userId)
    if (byUser) {
      return { kind: "account", customer: byUser }
    }
  }
  const account = input.accountByEmail.get(input.email)
  if (account) {
    return { kind: "account", customer: account }
  }
  const guest = input.guestByEmail.get(input.email)
  if (guest) {
    return { kind: "guest", customer: guest }
  }
  if (input.foreignGuestEmails.has(input.email)) {
    return { kind: "unattached" }
  }
  return {
    kind: "new_guest",
    foreignAccountEmail: input.foreignAccountEmails.has(input.email),
  }
}

// ---------------------------------------------------------------------------
// Reports (outside the repository, owner-only, ids only)
// ---------------------------------------------------------------------------

/**
 * Directory for import reports: CONVEX_IMPORT_REPORT_DIR, else
 * `import-reports/` next to the export (which lives in ../exports, outside
 * git, owner-only). Keep it out of the repository.
 */
export function importReportDir(): string {
  const configured = process.env.CONVEX_IMPORT_REPORT_DIR
  if (configured) {
    return path.resolve(configured)
  }
  const exportPath = process.env[CONVEX_EXPORT_ENV] ?? process.env.CONVEX_EXPORT_DIR
  const base = exportPath
    ? path.dirname(path.resolve(exportPath))
    : path.resolve(process.cwd(), "..", "..", "..", "exports")
  return path.join(base, "import-reports")
}

export function writeImportReport(fileName: string, content: string): string {
  const dir = importReportDir()
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, fileName)
  fs.writeFileSync(file, content, { mode: 0o600 })
  return file
}

// ---------------------------------------------------------------------------
// Metadata whitelists
// ---------------------------------------------------------------------------
//
// order.metadata, customer.metadata and the payment collection / shipping
// method data are readable by the customer through the store API. Only keys
// listed here are ever copied. Everything else from Convex (staff identities
// such as payment.updatedBy and the courier account, gateway sessions and
// payment links, wallet addresses, free-form notes) is left out. There is no
// staff-only column on a Medusa order, so the optional staff notes go to a
// sidecar file (see buildOrderInternalData), never into metadata.

function pick(
  source: Record<string, unknown> | null | undefined,
  allowed: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!source) {
    return out
  }
  for (const key of allowed) {
    if (key in source) {
      out[key] = source[key]
    }
  }
  return out
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical)
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)])
    )
  }
  return value
}

// Key order is not significant (jsonb reorders keys).
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}

export const ORDER_PAYMENT_KEYS = [
  "method",
  "status",
  "transactionId",
  "asset",
  "chain",
  "nativeValue",
  "usdValue",
  "paidAt",
  "refundedAt",
  "refundAmountCents",
  "paid_at_iso",
  "refunded_at_iso",
] as const

export const ORDER_SHIPPING_KEYS = [
  "method",
  "carrier",
  "trackingNumber",
  "estimatedDelivery",
  "shippedAt",
  "deliveredAt",
  "shipped_at_iso",
  "delivered_at_iso",
  "estimated_delivery_iso",
] as const

// Top-level keys the order import writes. Imported orders may carry no other
// `legacy_*` key (legacy_courier and legacy_internal are removed).
export const ORDER_METADATA_KEYS = [
  "legacy_source",
  "legacy_order_id",
  "legacy_order_number",
  "legacy_uuid",
  "legacy_user_id",
  "legacy_status",
  "legacy_created_at",
  "legacy_updated_at",
  "legacy_cancelled_at",
  "legacy_archived_at",
  "legacy_payment",
  "legacy_shipping",
  "legacy_pricing",
  "legacy_rewards",
  "legacy_guest",
  "legacy_total_mismatch_cents",
] as const

export function buildOrderPaymentMetadata(
  payment: ConvexPayment
): Record<string, unknown> {
  return pick(
    {
      ...payment,
      paid_at_iso: msToIso(payment.paidAt) ?? null,
      refunded_at_iso: msToIso(payment.refundedAt) ?? null,
    },
    ORDER_PAYMENT_KEYS
  )
}

export function buildOrderShippingMetadata(
  shipping: NonNullable<ConvexOrder["shipping"]>
): Record<string, unknown> {
  return pick(
    {
      ...shipping,
      shipped_at_iso: msToIso(shipping.shippedAt) ?? null,
      delivered_at_iso: msToIso(shipping.deliveredAt) ?? null,
      estimated_delivery_iso: msToIso(shipping.estimatedDelivery) ?? null,
    },
    ORDER_SHIPPING_KEYS
  )
}

/**
 * Staff-only context of an order: staff identities, courier account, gateway
 * session ids, payer wallet and the free-form staff notes. Written to the
 * report directory (owner-only JSONL) when CONVEX_IMPORT_INTERNAL_NOTES=true,
 * never to Medusa.
 */
export function buildOrderInternalData(order: ConvexOrder): Record<string, unknown> {
  const gateway = order.payment.gateway as Record<string, unknown> | undefined
  return {
    legacy_order_id: order._id,
    internal_notes: order.internalNotes ?? null,
    remarks: order.remarks ?? null,
    rep_follow_up_required: order.repFollowUpRequired ?? false,
    rep_follow_up_reason: order.repFollowUpReason ?? null,
    payment_updated_by: order.payment.updatedBy ?? null,
    payment_gateway_id: order.payment.gatewayId ?? null,
    payment_intent_id: order.payment.paymentIntentId ?? null,
    payment_gateway: gateway
      ? pick(gateway, ["id", "name", "provider", "status", "sessionId"])
      : null,
    payment_tx: order.payment.tx ?? null,
    crypto_verification: order.cryptoVerification ?? null,
    courier_id: order.courier ?? null,
    courier_account_id: order.courierAccountId ?? null,
  }
}

export type ScrubResult = {
  metadata: Record<string, unknown>
  changed: boolean
  // Dotted paths of the keys that were removed.
  removed: string[]
  // Values taken out of metadata that belong in a staff-only place.
  internal: Record<string, unknown>
}

function scrubNested(
  metadata: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
  removed: string[]
) {
  const value = metadata[key]
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const object = value as Record<string, unknown>
    for (const inner of Object.keys(object)) {
      if (!allowed.includes(inner)) {
        removed.push(`${key}.${inner}`)
      }
    }
    metadata[key] = pick(object, allowed)
  }
}

/** Removes the non-whitelisted import keys from an imported order's metadata. */
export function scrubOrderMetadata(
  input: Record<string, unknown> | null | undefined
): ScrubResult {
  const metadata: Record<string, unknown> = { ...(input ?? {}) }
  const removed: string[] = []
  if (typeof metadata.legacy_order_id !== "string") {
    return { metadata, changed: false, removed, internal: {} }
  }
  for (const key of Object.keys(metadata)) {
    if (
      key.startsWith("legacy_") &&
      !(ORDER_METADATA_KEYS as readonly string[]).includes(key)
    ) {
      removed.push(key)
      delete metadata[key]
    }
  }
  scrubNested(metadata, "legacy_payment", ORDER_PAYMENT_KEYS, removed)
  scrubNested(metadata, "legacy_shipping", ORDER_SHIPPING_KEYS, removed)
  return { metadata, changed: removed.length > 0, removed, internal: {} }
}

export const CUSTOMER_MEMBERSHIP_KEYS = [
  "tier",
  "billing_cadence",
  "expires_at",
  "payment_status",
  "cancelled_at",
  "active_perks",
  "age_confirmed_at",
] as const

export const CUSTOMER_GUEST_MEMBERSHIP_KEYS = [
  "card_id",
  "hsa_balance_cents",
  "purchased_at",
  "payment_status",
] as const

// legacy_fid (the old Firebase identifier) and membership.contact (a
// free-form record with emergency-contact and mailing details) are not shown
// to customers; they go to the loyalty account's legacy_internal metadata.
export const CUSTOMER_METADATA_KEYS = [
  "legacy_user_id",
  "legacy_source",
  "legacy_created_at",
  "legal_name",
  "date_of_birth",
  "gender",
  "account_type",
  "preferences",
  "alternate_email",
  "preferred_contact_method",
  "social_media",
  "cash_app_username",
  "membership",
  "guest_membership",
] as const

export function buildCustomerMetadata(
  user: ConvexUser,
  source = "convex"
): Record<string, unknown> {
  const membership = pick(
    {
      tier: user.membershipTier ?? "free",
      billing_cadence: user.membershipBillingCadence ?? null,
      expires_at: msToIso(user.membershipExpiry) ?? null,
      payment_status: user.membershipPaymentStatus ?? null,
      cancelled_at: msToIso(user.membershipCancelledAt) ?? null,
      active_perks: user.activePerks ?? [],
      age_confirmed_at: msToIso(user.ageConfirmedAt) ?? null,
    },
    CUSTOMER_MEMBERSHIP_KEYS
  )
  const guestMembership = pick(
    {
      card_id: user.guestMembershipCardId ?? null,
      hsa_balance_cents: user.guestHsaBalanceCents ?? null,
      purchased_at: msToIso(user.guestMembershipPurchasedAt) ?? null,
      payment_status: user.guestMembershipPaymentStatus ?? null,
    },
    CUSTOMER_GUEST_MEMBERSHIP_KEYS
  )
  const hasGuestMembership = Object.values(guestMembership).some(
    (value) => value !== null
  )
  return {
    legacy_user_id: user._id,
    legacy_source: source,
    legacy_created_at: msToIso(user.createdAt ?? user._creationTime) ?? null,
    legal_name: user.legalName ?? null,
    date_of_birth: user.dateOfBirth ?? null,
    gender: user.gender ?? null,
    account_type: user.accountType ?? null,
    preferences: user.preferences ?? null,
    alternate_email: user.contact?.alternateEmail ?? null,
    preferred_contact_method: user.contact?.preferredContactMethod ?? null,
    social_media: user.socialMedia ?? null,
    cash_app_username: user.cashAppUsername ?? null,
    membership,
    ...(hasGuestMembership ? { guest_membership: guestMembership } : {}),
  }
}

/** Customer data kept out of customer.metadata (see CUSTOMER_METADATA_KEYS). */
export function buildCustomerInternalData(user: ConvexUser): Record<string, unknown> {
  return {
    legacy_fid: user.fid ?? null,
    membership_contact: user.membershipContact ?? null,
  }
}

/** Removes the non-whitelisted import keys from an imported customer's metadata. */
export function scrubCustomerMetadata(
  input: Record<string, unknown> | null | undefined
): ScrubResult {
  const metadata: Record<string, unknown> = { ...(input ?? {}) }
  const removed: string[] = []
  const internal: Record<string, unknown> = {}
  if (typeof metadata.legacy_user_id !== "string") {
    return { metadata, changed: false, removed, internal }
  }
  for (const key of Object.keys(metadata)) {
    if (
      key.startsWith("legacy_") &&
      !(CUSTOMER_METADATA_KEYS as readonly string[]).includes(key)
    ) {
      removed.push(key)
      if (key === "legacy_fid" && metadata[key] != null) {
        internal.legacy_fid = metadata[key]
      }
      delete metadata[key]
    }
  }
  const membership = metadata.membership
  if (membership && typeof membership === "object" && !Array.isArray(membership)) {
    const contact = (membership as Record<string, unknown>).contact
    if (contact != null) {
      internal.membership_contact = contact
    }
  }
  scrubNested(metadata, "membership", CUSTOMER_MEMBERSHIP_KEYS, removed)
  scrubNested(metadata, "guest_membership", CUSTOMER_GUEST_MEMBERSHIP_KEYS, removed)
  return {
    metadata,
    changed: removed.length > 0 || !sameJson(metadata, input ?? {}),
    removed,
    internal,
  }
}

/** Strips email addresses and `Key (...)=(...)` values from an error message. */
export function redactPii(message: string): string {
  return message
    .replace(/Key \([^)]*\)=\([^)]*\)/g, "Key (...)=(...)")
    .replace(/[^\s@()<>,;"']+@[^\s@()<>,;"']+/g, "[email]")
}
