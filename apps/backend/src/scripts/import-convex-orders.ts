import { withDataWriteLock } from "../lib/data-requests/writer-guard"
import { importRowIsErased } from "../lib/data-requests/erasure-state"
import { ExecArgs, ICustomerModuleService, IOrderModuleService, IPaymentModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import {
  createOrderPaymentCollectionWorkflow,
  markPaymentCollectionAsPaid,
  refundPaymentWorkflow,
} from "@medusajs/medusa/core-flows"
import { LOYALTY_MODULE } from "../modules/loyalty"
import type LoyaltyModuleService from "../modules/loyalty/service"
import {
  ConvexAddressFields,
  ConvexOrder,
  ConvexOrderItem,
  ConvexStaff,
  ImportCustomerRow,
  buildOrderInternalData,
  buildOrderPaymentMetadata,
  buildOrderShippingMetadata,
  centsToAmount,
  chooseOrderCustomer,
  isImportCreatedAccount,
  isImportCreatedGuest,
  msToIso,
  normalizeEmail,
  openConvexExport,
  redactPii,
  toCountryCode,
  writeImportReport,
} from "../lib/convex-export"

// Imports Convex orders as historical Medusa orders. Read-only history:
//   - orders are written through the order module (not createOrderWorkflow),
//     so no stock is checked, no inventory reservation is created, prices are
//     not recalculated, taxes are not recomputed and no order.placed event
//     (and so no email or bridge call) fires;
//   - payments are recorded as captured (and refunded) on a payment
//     collection using the system provider, so admin shows the right payment
//     status; whitelisted payment detail goes to order.metadata.legacy_payment.
// Idempotent by metadata.legacy_order_id.
//
// Run import-convex-customers first so orders attach to the migrated
// customers.
//
// Who an order attaches to (Medusa does not verify emails, so an account that
// merely has the same email is not the buyer):
//   - the account the import created for the order's Convex user;
//   - else an account the import created for the same email;
//   - else a has_account=false guest customer the import created for the email;
//   - a native account (or native guest) with that email is never used: a new
//     guest customer is created instead, or, if a native guest already owns the
//     email (unique index on email + has_account), the order stays unowned.
// An account counts as import-created only when its metadata.legacy_user_id
// matches a loyalty account's legacy_user_id (customers can edit their own
// metadata, loyalty rows they cannot).
//
// Metadata: order.metadata is returned by the store API, so only whitelisted
// payment and shipping fields are copied (see convex-export.ts). Staff
// identities, the courier, gateway sessions and wallet addresses are never
// written to Medusa.
//
// Usage:
//   CONVEX_EXPORT_PATH=/path/to/export.zip \
//     npx medusa exec ./src/scripts/import-convex-orders.ts
//
// Set CONVEX_IMPORT_INTERNAL_NOTES=true to also export the staff-only data
// (internalNotes, remarks, rep follow-up, payment.updatedBy, courier ids,
// gateway ids) for every order in the export. It goes to an owner-only JSONL
// file in the import report directory (CONVEX_IMPORT_REPORT_DIR, default
// import-reports/ next to the export), NOT into Medusa: a Medusa order has no
// staff-only column and every order field (metadata, payment collections,
// shipping method data, line item detail) is readable by the customer.

const LEGACY_SOURCE = "convex"
const CURRENCY = "usd"

type MedusaOrderStatus = "pending" | "completed" | "canceled" | "archived"

type ProductEntry = {
  id: string
  title: string
  handle: string
  variants: Array<{
    id: string
    sku: string | null
    title: string
    denomination: number | null
  }>
}

// Convex order status -> Medusa order status. Medusa derives payment status
// from payment collections and fulfillment status from fulfillments; there are
// no fulfillments here (creating them would move stock), so shipping detail
// lives in metadata.legacy_shipping.
function mapStatus(order: ConvexOrder): MedusaOrderStatus {
  if (order.orderStatus === "cancelled") {
    return "canceled"
  }
  if (order.archivedAt) {
    return "archived"
  }
  switch (order.orderStatus) {
    case "shipped":
    case "delivered":
      return "completed"
    default:
      // pending_payment, order_processing, awaiting_courier_pickup, resend
      return "pending"
  }
}

// What the customer actually had to pay (mirrors resolveOrderPayableTotalCents
// in the original app): card and Cash App add the processing fee, crypto uses
// its own fee-inclusive total.
function payableCents(order: ConvexOrder): number {
  const method = order.payment.method
  if (
    (method === "crypto_commerce" || method === "crypto_transfer") &&
    (order.totalWithCryptoFeeCents ?? 0) > 0
  ) {
    return Math.round(order.totalWithCryptoFeeCents ?? 0)
  }
  if (method === "cards" || method === "cash_app") {
    return Math.max(0, order.totalCents + (order.processingFeeCents ?? 0))
  }
  return Math.round(order.totalCents)
}

// Splits `total` cents across weights, the last bucket absorbing rounding.
function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (total <= 0 || sum <= 0) {
    return weights.map(() => 0)
  }
  let remaining = total
  return weights.map((w, i) => {
    const share =
      i === weights.length - 1
        ? remaining
        : Math.min(remaining, Math.round((total * w) / sum))
    remaining -= share
    return share
  })
}

function mapAddress(a: ConvexAddressFields, fallbackPhone?: string) {
  return {
    first_name: a.firstName,
    last_name: a.lastName,
    company: a.company ?? undefined,
    address_1: a.addressLine1,
    address_2: a.addressLine2 ?? undefined,
    city: a.city,
    province: a.state,
    postal_code: a.zipCode,
    country_code: toCountryCode(a.country),
    phone: a.phone ?? fallbackPhone ?? undefined,
    metadata: {
      legacy_address_key: a.id,
      ...(a.telegram ? { telegram: a.telegram } : {}),
      ...(a.signal ? { signal: a.signal } : {}),
    },
  }
}

function shippingName(order: ConvexOrder): string {
  switch (order.shipping?.method) {
    case "express":
      return "Express shipping"
    case "overnight":
      return "Overnight shipping"
    case "pickup":
      return "Pickup"
    default:
      return "Shipping"
  }
}

export default async function importConvexOrders({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const orderModule: IOrderModuleService = container.resolve(Modules.ORDER)
  const customerModule: ICustomerModuleService = container.resolve(Modules.CUSTOMER)
  const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)

  const exp = await openConvexExport()
  logger.info(`Convex export: ${exp.source}`)

  // --- catalog lookup ---------------------------------------------------------
  const { data: products } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "handle",
      "metadata",
      "variants.id",
      "variants.sku",
      "variants.title",
      "variants.metadata",
    ],
    pagination: { skip: 0, take: 100000 },
  })
  const catalog = new Map<string, ProductEntry>()
  for (const p of products) {
    const legacyId = p.metadata?.legacy_id
    if (typeof legacyId !== "string") {
      continue
    }
    catalog.set(legacyId, {
      id: p.id,
      title: p.title,
      handle: p.handle,
      variants: (p.variants ?? []).filter(Boolean).map((v) => {
        const d = v!.metadata?.denomination
        return {
          id: v!.id,
          sku: v!.sku ?? null,
          title: v!.title,
          denomination: typeof d === "number" ? d : d != null ? Number(d) : null,
        }
      }),
    })
  }

  // --- region / sales channel -------------------------------------------------
  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id", "currency_code"],
    filters: { currency_code: CURRENCY },
  })
  const regionId = regions[0]?.id
  if (!regionId) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `No region with currency ${CURRENCY}; run the store setup first`
    )
  }
  const {
    data: [store],
  } = await query.graph({ entity: "store", fields: ["id", "default_sales_channel_id"] })
  let salesChannelId: string | undefined = store?.default_sales_channel_id ?? undefined
  if (!salesChannelId) {
    const { data: channels } = await query.graph({ entity: "sales_channel", fields: ["id"] })
    salesChannelId = channels[0]?.id
  }

  // --- already-imported orders --------------------------------------------------
  const imported = new Set<string>()
  const importedOrders = await orderModule.listOrders(
    {},
    { select: ["id", "metadata"], take: null }
  )
  for (const o of importedOrders) {
    const legacy = o.metadata?.legacy_order_id
    if (typeof legacy === "string") {
      imported.add(legacy)
    }
  }

  // --- customers ----------------------------------------------------------------
  const staff = (await exp.readAll<ConvexStaff>("staff")).filter((s) => !s.deletedAt)
  const staffUserIds = new Set(staff.map((s) => s.userId).filter(Boolean))

  const loyalty: LoyaltyModuleService = container.resolve(LOYALTY_MODULE)
  const accountIdByLegacyUser = new Map<string, string>()
  for (const acc of await loyalty.listLoyaltyAccounts(
    {},
    { select: ["customer_id", "legacy_user_id"], take: null }
  )) {
    if (acc.legacy_user_id) {
      accountIdByLegacyUser.set(acc.legacy_user_id, acc.customer_id)
    }
  }

  const customers = (await customerModule.listCustomers(
    {},
    { select: ["id", "email", "has_account", "metadata"], take: null }
  )) as ImportCustomerRow[]
  // Only customers the import created are ever attached to.
  const accountByLegacyUser = new Map<string, ImportCustomerRow>()
  const accountByEmail = new Map<string, ImportCustomerRow>()
  const guestByEmail = new Map<string, ImportCustomerRow>()
  const foreignAccountEmails = new Set<string>()
  const foreignGuestEmails = new Set<string>()
  for (const c of customers) {
    const key = normalizeEmail(c.email)
    if (c.has_account) {
      if (isImportCreatedAccount(c, accountIdByLegacyUser)) {
        accountByLegacyUser.set(c.metadata!.legacy_user_id as string, c)
        accountByEmail.set(key, c)
      } else {
        foreignAccountEmails.add(key)
      }
    } else if (isImportCreatedGuest(c)) {
      guestByEmail.set(key, c)
    } else {
      foreignGuestEmails.add(key)
    }
  }

  const stats = {
    total: 0,
    created: 0,
    existing: 0,
    erasedSkipped: 0,
    failed: [] as string[],
    byAccount: 0,
    byGuestCustomer: 0,
    guestCustomersCreated: 0,
    guestInsteadOfNativeAccount: [] as string[],
    unattached: [] as string[],
    staffOrders: 0,
    matchedLines: 0,
    customLines: 0,
    unknownProducts: new Map<string, number>(),
    paymentsCaptured: 0,
    paymentsRefunded: 0,
    totalMismatches: [] as string[],
    byStatus: new Map<string, number>(),
  }

  async function resolveCustomer(order: ConvexOrder): Promise<ImportCustomerRow | null> {
    const email = normalizeEmail(order.contactEmail)
    const isStaffUser = !!order.userId && staffUserIds.has(order.userId)
    if (isStaffUser) {
      stats.staffOrders += 1
    }
    const choice = chooseOrderCustomer({
      isStaffUser,
      userId: order.userId,
      email,
      accountByLegacyUser,
      accountByEmail,
      guestByEmail,
      foreignAccountEmails,
      foreignGuestEmails,
    })
    switch (choice.kind) {
      case "account":
        stats.byAccount += 1
        return choice.customer
      case "guest":
        stats.byGuestCustomer += 1
        return choice.customer
      case "unattached":
        stats.unattached.push(order._id)
        return null
      case "new_guest": {
        if (choice.foreignAccountEmail) {
          stats.guestInsteadOfNativeAccount.push(order._id)
        }
        const metadata = { legacy_source: LEGACY_SOURCE, legacy_guest: true }
        const created = await customerModule.createCustomers({
          email,
          first_name: order.shippingAddress.firstName,
          last_name: order.shippingAddress.lastName,
          phone: order.contactPhone ?? order.shippingAddress.phone,
          has_account: false,
          metadata,
        })
        const row: ImportCustomerRow = {
          id: created.id,
          email,
          has_account: false,
          metadata,
        }
        guestByEmail.set(email, row)
        stats.guestCustomersCreated += 1
        stats.byGuestCustomer += 1
        return row
      }
    }
  }

  function buildLineItem(item: ConvexOrderItem) {
    const entry = catalog.get(item.productId)
    const denom = item.denomination
    let variant: ProductEntry["variants"][number] | undefined
    if (entry) {
      variant =
        denom === undefined || denom === null
          ? entry.variants.length === 1
            ? entry.variants[0]
            : entry.variants.find((v) => v.denomination === null)
          : entry.variants.find(
              (v) => v.denomination !== null && Math.abs(v.denomination - denom) < 1e-9
            )
    }
    if (variant) {
      stats.matchedLines += 1
    } else {
      stats.customLines += 1
      stats.unknownProducts.set(
        item.productId,
        (stats.unknownProducts.get(item.productId) ?? 0) + 1
      )
    }

    const quantity = Math.max(1, Math.round(item.quantity))
    return {
      title: item.productName,
      subtitle: variant?.title ?? (denom != null ? String(denom) : undefined),
      thumbnail: item.productImage || undefined,
      quantity,
      // Exact line total / quantity, so the line total always equals Convex's.
      unit_price: centsToAmount(item.totalPriceCents) / quantity,
      requires_shipping: true,
      is_discountable: true,
      is_tax_inclusive: false,
      ...(entry && variant
        ? {
            product_id: entry.id,
            product_title: entry.title,
            product_handle: entry.handle,
            variant_id: variant.id,
            variant_sku: variant.sku ?? undefined,
            variant_title: variant.title,
          }
        : {
            product_title: item.productName,
            product_handle: item.productSlug,
            variant_title: denom != null ? String(denom) : undefined,
          }),
      metadata: {
        legacy_product_id: item.productId,
        legacy_product_slug: item.productSlug,
        legacy_denomination: denom ?? null,
        legacy_unit_price_cents: item.unitPriceCents,
        legacy_total_price_cents: item.totalPriceCents,
        legacy_matched_variant: !!variant,
        category: item.category ?? null,
        category_slug: item.categorySlug ?? null,
        brand: item.brand ?? null,
        tier: item.tier ?? null,
        weight: item.weight ?? null,
        unit_count: item.unitCount ?? null,
        legacy_deal_id: item.dealId ?? null,
      },
    }
  }

  const importInternalNotes = process.env.CONVEX_IMPORT_INTERNAL_NOTES === "true"
  const internalLines: Array<{ subject: Record<string, unknown>; content: string }> = []
  for await (const order of exp.stream<ConvexOrder>("orders")) {
    await withDataWriteLock(container, async () => {
      stats.total += 1
      if (await importRowIsErased(container, order, "order")) {
        stats.erasedSkipped += 1
        return
      }
      if (importInternalNotes) {
        internalLines.push({
          subject: { _id: order._id, userId: order.userId, contactEmail: order.contactEmail, email: (order as unknown as { email?: string }).email },
          content: JSON.stringify(buildOrderInternalData(order)),
        })
      }
      if (imported.has(order._id)) {
        stats.existing += 1
        return
      }

      let createdOrderId: string | undefined
      try {
        const customer = await resolveCustomer(order)
        const status = mapStatus(order)
        const payable = payableCents(order)
        const feeCents = Math.max(0, payable - Math.round(order.totalCents))

        // --- lines ---------------------------------------------------------------
        const lines = order.items.map(buildLineItem)
        const lineTotals = order.items.map((i) => Math.round(i.totalPriceCents))

        // Discounts are line item adjustments, split in proportion to line totals.
        const coupon = Math.round(order.couponDiscountCents ?? 0)
        const methodDiscount = Math.round(order.paymentMethodDiscountCents ?? 0)
        const credit = Math.round(order.redeemedStoreCreditCents ?? 0)
        const otherDiscount = Math.max(
          0,
          Math.round(order.discountCents ?? 0) - coupon - methodDiscount - credit
        )
        const adjustmentKinds = [
          { code: order.couponCode ?? "legacy-coupon", description: "Coupon", cents: coupon },
          { code: "payment-method-discount", description: "Payment method discount", cents: methodDiscount },
          { code: "store-credit", description: "Store credit redeemed", cents: credit },
          { code: "legacy-discount", description: "Discount", cents: otherDiscount },
        ].filter((k) => k.cents > 0)

        const adjustmentsPerLine: Array<
          Array<{ code: string; description: string; amount: number }>
        > = lines.map(() => [])
        const remainingPerLine = [...lineTotals]
        for (const kind of adjustmentKinds) {
          const shares = allocate(kind.cents, remainingPerLine)
          shares.forEach((share, i) => {
            if (share > 0) {
              adjustmentsPerLine[i].push({
                code: kind.code,
                description: kind.description,
                amount: centsToAmount(share),
              })
              remainingPerLine[i] -= share
            }
          })
        }

        // Tax as a flat rate over the discounted lines, so the tax total equals
        // Convex's taxCents.
        const taxable = remainingPerLine.reduce((a, b) => a + b, 0)
        const taxCents = Math.round(order.taxCents ?? 0)
        const taxRate = taxable > 0 && taxCents > 0 ? (taxCents / taxable) * 100 : 0

        const items = lines.map((line, i) => ({
          ...line,
          adjustments: adjustmentsPerLine[i],
          tax_lines:
            taxRate > 0
              ? [
                  {
                    code: "legacy-sales-tax",
                    description: "Sales tax (imported)",
                    rate: taxRate,
                  },
                ]
              : [],
        }))

        if (feeCents > 0) {
          items.push({
            title:
              order.payment.method === "crypto_commerce" ||
              order.payment.method === "crypto_transfer"
                ? "Crypto processing fee"
                : "Payment processing fee",
            subtitle: undefined,
            thumbnail: undefined,
            quantity: 1,
            unit_price: centsToAmount(feeCents),
            requires_shipping: false,
            is_discountable: false,
            is_tax_inclusive: false,
            metadata: { legacy_fee: true, legacy_fee_cents: feeCents },
            adjustments: [],
            tax_lines: [],
          } as unknown as (typeof items)[number])
        }

        const shippingCents = Math.round(order.shippingCents ?? 0)
        const shippingMethods =
          shippingCents > 0 || order.shipping?.method
            ? [
                {
                  name: shippingName(order),
                  amount: centsToAmount(shippingCents),
                  is_tax_inclusive: false,
                  data: {
                    legacy_method: order.shipping?.method ?? null,
                    carrier: order.shipping?.carrier ?? null,
                    tracking_number: order.shipping?.trackingNumber ?? null,
                  },
                },
              ]
            : []

        // --- metadata --------------------------------------------------------------
        const metadata: Record<string, unknown> = {
          legacy_source: LEGACY_SOURCE,
          legacy_order_id: order._id,
          legacy_order_number: order.orderNumber,
          legacy_uuid: order.uuid ?? null,
          legacy_user_id: order.userId,
          legacy_status: order.orderStatus,
          legacy_created_at: msToIso(order.createdAt ?? order._creationTime) ?? null,
          legacy_updated_at: msToIso(order.updatedAt) ?? null,
          legacy_cancelled_at: msToIso(order.cancelledAt) ?? null,
          legacy_archived_at: msToIso(order.archivedAt) ?? null,
          legacy_payment: buildOrderPaymentMetadata(order.payment),
          legacy_shipping: order.shipping ? buildOrderShippingMetadata(order.shipping) : null,
          legacy_pricing: {
            subtotal_cents: order.subtotalCents,
            tax_cents: order.taxCents,
            shipping_cents: order.shippingCents,
            discount_cents: order.discountCents ?? 0,
            coupon_code: order.couponCode ?? null,
            coupon_discount_cents: order.couponDiscountCents ?? 0,
            payment_method_discount_cents: order.paymentMethodDiscountCents ?? 0,
            processing_fee_cents: order.processingFeeCents ?? 0,
            crypto_fee_cents: order.cryptoFeeCents ?? 0,
            total_cents: order.totalCents,
            total_with_crypto_fee_cents: order.totalWithCryptoFeeCents ?? null,
            paid_amount_cents: order.paidAmountCents ?? null,
            outstanding_balance_cents: order.outstandingBalanceCents ?? null,
            payable_cents: payable,
          },
          legacy_rewards: {
            points_earned: order.pointsEarned ?? null,
            points_multiplier: order.pointsMultiplier ?? null,
            store_credit_cents_earned: order.storeCreditCents ?? 0,
            store_credit_cents_redeemed: order.redeemedStoreCreditCents ?? 0,
          },
          customer_notes: order.customerNotes ?? null,
          utm: {
            source: order.utmSource ?? null,
            medium: order.utmMedium ?? null,
            campaign: order.utmCampaign ?? null,
            term: order.utmTerm ?? null,
            content: order.utmContent ?? null,
          },
          legacy_guest: !order.userId,
        }

        // --- create ---------------------------------------------------------------
        const phone = order.contactPhone ?? order.shippingAddress.phone
        const created = await orderModule.createOrders({
          region_id: regionId,
          customer_id: customer?.id,
          sales_channel_id: salesChannelId,
          // Canceled orders are created open and canceled last: the payment
          // workflows refuse to touch an order that is already canceled.
          status: status === "canceled" ? "pending" : status,
          email: normalizeEmail(order.contactEmail),
          currency_code: CURRENCY,
          no_notification: true,
          shipping_address: mapAddress(order.shippingAddress, phone),
          billing_address: mapAddress(order.billingAddress ?? order.shippingAddress, phone),
          items,
          shipping_methods: shippingMethods,
          metadata,
          // Historical timestamps and the original order number.
          ...({
            created_at: new Date(order.createdAt ?? order._creationTime),
          } as Record<string, unknown>),
        } as Parameters<typeof orderModule.createOrders>[0])
        createdOrderId = created.id

        const {
          data: [fresh],
        } = await query.graph({
          entity: "order",
          fields: ["id", "total"],
          filters: { id: created.id },
        })
        const medusaTotal = Number(fresh?.total ?? 0)
        const diffCents = Math.round(medusaTotal * 100) - payable
        if (diffCents !== 0) {
          stats.totalMismatches.push(
            `${order.orderNumber}: medusa ${medusaTotal.toFixed(2)} vs convex ${(payable / 100).toFixed(2)}`
          )
        }
        // The original order number is what customers know; Medusa shows
        // custom_display_id in place of display_id when it is set.
        await orderModule.updateOrders(created.id, {
          ...({ custom_display_id: order.orderNumber } as Record<string, unknown>),
          ...(diffCents !== 0
            ? { metadata: { ...metadata, legacy_total_mismatch_cents: diffCents } }
            : {}),
        })

        // --- payment --------------------------------------------------------------
        const paymentStatus = order.payment.status
        const wasPaid =
          paymentStatus === "completed" ||
          paymentStatus === "refunded" ||
          paymentStatus === "partially_refunded"
        if (wasPaid && medusaTotal > 0) {
          const {
            result: [collection],
          } = await createOrderPaymentCollectionWorkflow(container).run({
            input: { order_id: created.id, amount: medusaTotal },
          })
          await paymentModule.updatePaymentCollections(collection.id, {
            metadata: {
              legacy_order_id: order._id,
              legacy_payment_method: order.payment.method,
              legacy_payment_status: paymentStatus,
              legacy_transaction_id: order.payment.transactionId ?? null,
              legacy_paid_at: msToIso(order.payment.paidAt) ?? null,
            },
          })
          const { result: payment } = await markPaymentCollectionAsPaid(container).run({
            input: {
              payment_collection_id: collection.id,
              order_id: created.id,
              captured_by: "convex-import",
            },
          })
          stats.paymentsCaptured += 1

          if (paymentStatus !== "completed" && payment) {
            const refundCents =
              paymentStatus === "refunded" && !order.payment.refundAmountCents
                ? Math.round(medusaTotal * 100)
                : Math.round(order.payment.refundAmountCents ?? 0)
            if (refundCents > 0) {
              await refundPaymentWorkflow(container).run({
                input: {
                  payment_id: payment.id,
                  amount: Math.min(centsToAmount(refundCents), medusaTotal),
                  created_by: "convex-import",
                  note: "Imported from Convex",
                },
              })
              stats.paymentsRefunded += 1
            }
          }
        }

        if (status === "canceled") {
          await orderModule.updateOrders(created.id, {
            status: "canceled",
            ...({ canceled_at: new Date(order.cancelledAt ?? order.updatedAt ?? Date.now()) } as Record<string, unknown>),
          })
        }
        stats.created += 1
        stats.byStatus.set(status, (stats.byStatus.get(status) ?? 0) + 1)
      } catch (error) {
        // Drop a half-written order so the next run starts it again.
        if (createdOrderId) {
          await orderModule.deleteOrders([createdOrderId]).catch(() => undefined)
        }
        stats.failed.push(`${order.orderNumber} (${order._id}): ${redactPii((error as Error).message)}`)
      }
    })
  }

  const attachmentReport = writeImportReport(
    "import-convex-orders.attachments.json",
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        note: "legacy order ids only",
        guest_customer_instead_of_native_account: stats.guestInsteadOfNativeAccount,
        left_unowned_native_guest_holds_email: stats.unattached,
      },
      null,
      2
    ) + "\n"
  )
  let internalCount = 0
  const internalFile = importInternalNotes
    ? await withDataWriteLock(container, async () => {
        // Erasure may run between streamed rows. Recheck before the synchronous file write while
        // holding the shared boundary, so buffered personal content cannot escape after erasure.
        const permitted: string[] = []
        for (const entry of internalLines) if (!await importRowIsErased(container, entry.subject, "order")) permitted.push(entry.content)
        internalCount = permitted.length
        return writeImportReport("import-convex-orders.internal.jsonl", permitted.join("\n") + (permitted.length ? "\n" : ""))
      })
    : null

  logger.info("--- import-convex-orders summary ---")
  logger.info(`erased import records skipped: ${stats.erasedSkipped}`)
  logger.info(
    `orders in export:       ${stats.total} (${stats.created} created, ${stats.existing} already imported, ${stats.failed.length} failed)`
  )
  logger.info(
    `attached to:            ${stats.byAccount} account customers, ${stats.byGuestCustomer} guest customers ` +
      `(${stats.guestCustomersCreated} guest customers created, ${stats.staffOrders} orders by staff users treated as guest)`
  )
  logger.info(
    `not attached to a native account: ${stats.guestInsteadOfNativeAccount.length} orders matched a native ` +
      `account email and got a guest customer; ${stats.unattached.length} left without a customer ` +
      `(native guest owns the email). Ids in ${attachmentReport}`
  )
  logger.info(
    internalFile
      ? `staff-only order data:  ${internalCount} records written to ${internalFile} (not in Medusa)`
      : `staff-only order data:  not exported (set CONVEX_IMPORT_INTERNAL_NOTES=true)`
  )
  logger.info(
    `status (medusa):        ` +
      ([...stats.byStatus.entries()].map(([k, v]) => `${k}=${v}`).join(", ") || "none")
  )
  logger.info(
    `line items:             ${stats.matchedLines} matched to variants, ${stats.customLines} custom (product or size not in catalog)`
  )
  if (stats.unknownProducts.size) {
    logger.warn(
      `lines without a catalog match (product or size not in Medusa), legacy product ids: ${[...stats.unknownProducts.entries()]
        .map(([id, n]) => `${id} x${n}`)
        .join(", ")}`
    )
  }
  logger.info(
    `payments:               ${stats.paymentsCaptured} captured, ${stats.paymentsRefunded} refunded`
  )
  if (stats.totalMismatches.length) {
    logger.warn(`total mismatches (${stats.totalMismatches.length}):`)
    stats.totalMismatches.forEach((m) => logger.warn(`  ${m}`))
  } else {
    logger.info("totals:                 every created order total matches Convex to the cent")
  }
  stats.failed.forEach((f) => logger.error(`  FAILED ${f}`))
}
