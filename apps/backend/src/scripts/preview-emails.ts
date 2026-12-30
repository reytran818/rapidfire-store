// From apps/backend use node -r ts-node/register/transpile-only src/scripts/preview-emails.ts <folder>.
// Only renderers and synthetic data. No runtime settings, database or delivery.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { renderComplianceReminder } from "../lib/compliance/reminder"
import type { EmailRuntimeConfig } from "../lib/email/config"
import { renderBriefEmail } from "../lib/forecasting/brief"
import { buildDigest, renderLowStockDigest } from "../lib/inventory/low-stock/digest"
import { renderStaffSecurityAlert } from "../lib/staff/security-email"
import {
  esc, renderDocument, renderTemplate, type Brand, type MarketingFooter,
  type OrderView, type RenderedEmail, type TemplateInput,
} from "../modules/email/templates"
import { renderDeliveryUpdate } from "../modules/email/templates/delivery-update"

const shop = "https://example.com"
const account = shop + "/us/account"
const adminUrl = shop + "/app/orders"
const productTitle = "Coastal Fog Flower"
const windowLabel = "Dec 31, 2:00 PM to 4:00 PM PST"
const cancelsAt = "Dec 30, 2026, 5:00 PM"
const resetUrl = account + "/reset-password?token=preview&email=shopper%40example.com"

export function previewBrand(full: boolean): Brand {
  return {
    storefrontUrl: shop,
    supportEmail: full ? "support@example.com" : null,
    complianceFooter: "Rapid Fire products are for adults 21 and over only. Keep out of reach of children and pets.",
  }
}

export function previewOrder(full: boolean): OrderView {
  return {
    id: "order_preview", displayId: "82741", firstName: full ? "Shopper" : null,
    placedOn: full ? "Dec 30, 2026, 9:00 AM" : null,
    items: full ? [
      { title: productTitle, variant: "3.5 g", quantity: 1, unitPrice: "$36.00", total: "$36.00" },
      { title: "Summit OG Pre-roll", variant: "1 g", quantity: 2, unitPrice: "$12.00", total: "$24.00" },
    ] : [{ title: productTitle, variant: null, quantity: 1, unitPrice: "$36.00", total: "$36.00" }],
    totals: full ? [["Subtotal", "$60.00"], ["Shipping", "$12.99"], ["Total (tax included)", "$72.99"]] : [["Total", "$36.00"]],
    total: full ? "$72.99" : "$36.00",
    shippingMethod: full ? "Standard shipping" : null,
    address: full ? { name: "Example Shopper", lines: ["1 Example Street", "Example City, CA 00000"] } : null,
    payment: { methodLabel: full ? "Card" : null, paid: full, instructions: null },
    viewUrl: full ? account + "/orders/details/order_preview" : null,
  }
}

export function previewMessages(full: boolean): Record<string, RenderedEmail> {
  const brand = previewBrand(full)
  const order = previewOrder(full)
  const { displayId, firstName, items, total } = order
  const { methodLabel } = order.payment
  const preferencesUrl = account + "/email-preferences"
  const marketing: MarketingFooter = {
    reason: "You asked to receive emails from Rapid Fire.",
    unsubscribeUrl: shop + "/us/unsubscribe?t=preview",
    oneClickUrl: shop + "/api/email/unsubscribe?t=preview",
    preferencesUrl: full ? preferencesUrl : null,
    postalAddress: "1 Example Street, Example City, CA 00000",
  }
  const productUrl = shop + "/us/products/coastal-fog"
  const sizeLabel = full ? "3.5 g" : null
  const confirmUrl = shop + "/us/email/confirm?t=preview"
  const cart = {
    firstName, items, subtotal: full ? "$60.00" : "$36.00", restoreUrl: shop + "/us/cart/recover?t=preview",
    marketing: { ...marketing, reason: "You started a checkout with this email address." },
  }
  const cash: OrderView = {
    ...order,
    payment: {
      methodLabel: "Cash App", paid: false,
      instructions: {
        kind: "cashapp", paid: false, amount: total, notes: [],
        cashtag: full ? "$ExamplePreview" : null, reference: full ? "RF-EXAMPLE" : null,
        payUrl: full ? shop + "/preview/payment" : null, expiresAt: full ? cancelsAt : null,
      },
    },
  }
  const inputs: TemplateInput[] = [
    { template: "order-confirmation", data: order },
    { template: "order-shipped", data: {
      order, carrier: full ? "Example Post" : null, trackingNumber: full ? "EX10428741" : null,
      trackingUrl: full ? shop + "/shipment/EX10428741" : null,
    } },
    { template: "order-delivered", data: { order, deliveredOn: full ? "Dec 31, 2026" : null } },
    { template: "payment-received", data: { order, amount: total, methodLabel } },
    { template: "cashapp-payment-reminder", data: { order: cash, cancelsAt } },
    { template: "order-cancelled", data: order },
    { template: "order-refunded", data: { order, amount: full ? "$12.00" : total, methodLabel, manualPayout: false, full: !full } },
    { template: "password-reset", data: { kind: "reset", audience: "customer", firstName, resetUrl, expiresInMinutes: 15 } },
    { template: "claim-your-account", data: { kind: "claim", audience: "customer", firstName, resetUrl, expiresInMinutes: 15 } },
    { template: "verify-email", data: { verifyUrl: shop + "/us/verify-account?token=preview", expiresInMinutes: 60 } },
    { template: "welcome", data: {
      firstName, shopUrl: shop + "/us", accountUrl: account, preferencesUrl,
      couponCode: full ? "EXAMPLE" : null, marketing: full ? marketing : null,
    } },
    { template: "marketing-confirm", data: { firstName, confirmUrl, expiresInDays: 7 } },
    { template: "stock-alert-confirm", data: {
      firstName, productTitle, sizeLabel, marketing, confirmUrl: shop + "/us/stock-alerts/confirm?t=preview", expiresInDays: 7,
    } },
    { template: "back-in-stock", data: { firstName, productTitle, sizeLabel, marketing, productUrl } },
    { template: "reorder-reminder", data: {
      firstName, productTitle, lastOrderedOn: full ? "Dec 2, 2026" : null, marketing, productUrl, ordersUrl: account + "/orders",
    } },
    { template: "abandoned-cart-1", data: { ...cart, step: 1 } },
    { template: "abandoned-cart-2", data: { ...cart, step: 2 } },
    { template: "store-news", data: {
      subject: "News from Rapid Fire", headline: "A closer look at the shop",
      paragraphs: ["Browse by category or look up a product by name.", "Choose a size to see its price."],
      shopUrl: full ? shop + "/us/store" : null, marketing, testNote: full ? "This preview is for staff." : null,
    } },
    { template: "staff-new-order", data: {
      displayId, total, itemCount: full ? 3 : 1, customerName: firstName, customerEmail: full ? "shopper@example.com" : null,
      shipTo: full ? "Example City, CA" : null, paymentLabel: methodLabel, paid: full, adminUrl,
    } },
    { template: "staff-action-required", data: {
      title: "PAID CRYPTO ORDER NEEDS STAFF ACTION", kind: "paid_crypto_needs_action",
      paymentSessionId: full ? "payses_preview" : null, cartId: full ? "cart_preview" : null,
      orderId: full ? order.id : null, reason: "Order completion failed.", detectedAt: "Dec 30, 2026, 9:04 AM",
      adminUrl: full ? adminUrl : null,
    } },
    { template: "staff-invite", data: {
      email: "new.colleague@example.com", roleLabel: "Support", inviteUrl: shop + "/app/invite?token=preview",
      expires: full ? "January 2, 2027 at 12:00 PM Pacific time" : null,
    } },
    { template: "staff-alert-digest", data: { sentInWindow: 60, limit: 60, windowMinutes: 60, adminUrl } },
  ]
  const messages: Record<string, RenderedEmail> = {}
  for (const input of inputs) messages[input.template] = renderTemplate(input, brand)
  const delivery = { displayId, window: windowLabel, eta: full ? "3:15 PM PST" : null }
  messages["out-for-delivery"] = renderDeliveryUpdate({ ...delivery, kind: "out" }, brand)
  messages["delivery-window-changed"] = renderDeliveryUpdate({ ...delivery, kind: "changed" }, brand)

  // Additional staff callers use the compact renderDocument layout directly.
  const config: EmailRuntimeConfig = {
    ...brand, provider: "none", production: false, backendUrl: shop, staffRecipients: [], devAllowlist: [],
  }
  messages["password-reset-staff"] = renderTemplate({ template: "password-reset", data: {
    kind: "reset", audience: "staff", firstName: full ? "Alex" : null, resetUrl: shop + "/app/reset-password?token=preview", expiresInMinutes: 15,
  } }, brand)
  messages["staff-security-alert"] = renderStaffSecurityAlert({
    kind: "login_failures", title: "Repeated sign-in failures", detail: "Several admin sign-in attempts failed.",
    rows: full ? [["Attempts", "6"]] : [], adminUrl: shop + "/app/activity",
  }, brand)
  messages["staff-compliance-reminder"] = renderComplianceReminder(full ? [{
    id: "preview", kind: "other", title: "Review filing calendar", due_date: "2027-01-02", notes: null, done: false,
  }] : [], "2026-12-30", config)
  messages["staff-buying-brief"] = renderBriefEmail(full ? "Review stock levels.\n\nCheck reorder quantities before buying." : "Review inventory.", "2026-12-28", config)
  messages["staff-low-stock-digest"] = renderLowStockDigest(buildDigest(full ? [{
    inventory_item_id: "preview", sku: "EX01", label: productTitle, product_id: null, product_handle: null,
    stocked: 4, reserved: 2, available: 2, threshold: 5, threshold_source: "default", state: "low",
    is_pool: false, unit: "unit", sizes: [],
  }] : [], new Set()), "Dec 30", config)
  // The staff hold has no standalone renderer. Exercise its single-paragraph document shape.
  messages["delivery-staff-attention"] = renderDocument({
    subject: "Paid delivery needs staff attention", preheader: "A recorded delivery promise needs review.",
    heading: "Delivery needs staff attention", blocks: [{ type: "p", text: "Cart cart_preview: Review the delivery promise." }],
  }, brand)
  return messages
}

export function writePreviews(folder: string) {
  const images = join(folder, "email")
  mkdirSync(images, { recursive: true })
  const assets = join(__dirname, "../../../storefront/public/brand/email")
  const cards = Object.entries(previewMessages(true)).map(([id, mail]) => {
    // Keep links on the example domain. The gallery can be opened directly from disk.
    const html = mail.html.replace(/src="https:\/\/example\.com\/brand\/email\/([a-z]+\.png)"/g, (_, name) => {
      copyFileSync(join(assets, name), join(images, name))
      return `src="email/${name}"`
    })
    writeFileSync(join(folder, id + ".html"), html)
    writeFileSync(join(folder, id + ".txt"), mail.text)
    return `<article><h2><a href="${id}.html">${esc(mail.subject)}</a></h2>
      <p>${id} / <a href="${id}.txt">Plain text</a></p>
      <iframe title="${id}" src="${id}.html"></iframe></article>`
  })
  writeFileSync(join(folder, "index.html"), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rapid Fire email previews</title><style>
body{margin:20px;background:#111;color:white;font:16px Arial,sans-serif}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,375px),1fr));gap:32px}
article{display:flex;flex-direction:column;min-width:0}h2{font-size:18px;margin:0}p{margin:auto 0 12px;padding-top:8px}
a{color:#ff90ce}iframe{border:0;background:white;width:100%;height:960px}
</style><h1>Rapid Fire / Email previews</h1><p>Fictional data. Open a subject for the full message.</p>
<main>${cards.join("\n")}</main></html>`)
}

if (require.main === module) {
  if (process.argv[2]) {
    writePreviews(process.argv[2])
  } else {
    process.stderr.write("Supply an output folder for the email previews\n")
    process.exitCode = 1
  }
}
