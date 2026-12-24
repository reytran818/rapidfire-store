import fs from "node:fs"
import path from "node:path"
import { guardedUpdateMethods } from "../writer-guard"

// The erasure writer guard unwraps the calling conventions core-flows uses on EVERY module it guards (cart, customer,
// order, payment, pricing, promotion ...): METHODS comes from the guard's own entity list, so a newly guarded entity is
// scanned without editing this file. If an upgrade adds
// or changes one of those calls, this list changes and this test fails in the plain unit run, before the address
// step breaks. Then extend writer-guard.ts, the real-workflow spec integration-tests/http/cart-update-workflow and
// the real-module spec integration-tests/modules/cart-writer-guard (run `npm run verify -- --integration`), and
// update EXPECTED below. The scan ignores the receiver name, so `this.cartService_.updateCarts(` is found too.
//
// `updateLineItems(i.id, {...})` (the line-item step, an id plus a data object) is a pinned shape like the rest:
// the real-module spec calls exactly `updateLineItems(line.id, { quantity })`.
const EXPECTED = [
  ".updateAddresses(addressesToUpdate)",
  ".updateAuthIdentities({ id: authIdentity.id, app_metadata: appMetadata, })",
  ".updateCarts(data)",
  ".updateCarts(dataToUpdate)",
  ".updateCustomerAddresses(c.id, { ...c })",
  ".updateCustomerAddresses(data.selector, data.update)",
  ".updateCustomerAddresses({ customer_id: customerIds, [field]: true }, { [field]: false })",
  ".updateCustomerAddresses({ id: addressesToSet }, { is_default_billing: true })",
  ".updateCustomerAddresses({ id: addressesToSet }, { is_default_shipping: true })",
  ".updateCustomerGroups(c.id, { name: c.name, metadata: c.metadata, })",
  ".updateCustomerGroups(data.selector, data.update)",
  ".updateCustomers(c.id, { first_name: c.first_name, last_name: c.last_name, email: c.email, phone: c.phone, metadata: c.metadata, })",
  ".updateCustomers(data.selector, data.update)",
  ".updateFulfillment(id, data)",
  ".updateLineItems(<id>, {...})",
  ".updateLineItems(batch)",
  ".updateLineItems(input.selector, input.data)",
  ".updateLineItems(items)",
  ".updateLineItems(itemsToUpdate)",
  ".updateOrderChangeActions(data)",
  ".updateOrderChangeActions(dataBeforeUpdate)",
  ".updateOrderChanges(data)",
  ".updateOrderChanges(dataBeforeUpdate)",
  ".updateOrderChanges(rollbackData)",
  ".updateOrderClaims(data.map((dt) => { const { id, ...rest } = dt; return { selector: { id }, data: rest, }; }))",
  ".updateOrderClaims(dataBeforeUpdate.map((dt) => { const { id, ...rest } = dt; return { selector: { id }, data: rest, }; }))",
  ".updateOrderExchanges(data.map((dt) => { const { id, ...rest } = dt; return { selector: { id }, data: rest, }; }))",
  ".updateOrderExchanges(dataBeforeUpdate.map((dt) => { const { id, ...rest } = dt; return { selector: { id }, data: rest, }; }))",
  ".updateOrderLineItems(batch.map((item) => ({ selector: { id: item.id }, data: { title: item.title, subtitle: item.subtitle, product_title: item.product_title, product_description: item.product_description, product_subtitle: item.product_subtitle, product_type: item.product_type, product_collection: item.product_collection, product_handle: item.product_handle, variant_title: item.variant_title, }, })))",
  ".updateOrderLineItems(itemsToUpdate)",
  ".updateOrderShippingMethods([ { id: input.shipping_method_id, shipping_option_id: input.shipping_option_id, amount: input.amount, }, ])",
  ".updateOrderShippingMethods([input])",
  ".updateOrderShippingMethods(data)",
  ".updateOrderShippingMethods(dataBeforeUpdate)",
  ".updateOrderShippingMethods(data.shippingMethods.map((sm) => ({ ...sm, name: sm.shipping_option_id ? shippingOptionTranslationMap.get(sm.shipping_option_id) : sm.name, })))",
  ".updateOrderShippingMethods(input.map(({ id, after }) => ({ id, shipping_option_id: after.shipping_option_id, amount: after.amount, })))",
  ".updateOrderShippingMethods(input.shippingMethods.map(({ id, before }) => ({ id, shipping_option_id: before.shipping_option_id, amount: before.amount, })))",
  ".updateOrders([ { id, status: utils_1.OrderStatus.PENDING, is_draft_order: false, }, ])",
  ".updateOrders([ { id: order.id, ...input, }, ])",
  ".updateOrders([ { id: prevData.id, status: utils_1.OrderStatus.DRAFT, is_draft_order: true, }, ])",
  ".updateOrders([prevData])",
  ".updateOrders(archived)",
  ".updateOrders(canceled)",
  ".updateOrders(completed)",
  ".updateOrders(data.selector, data.update)",
  ".updateOrders(prevData)",
  ".updatePaymentCollections(data.selector, data.update)",
  ".updatePriceLists(data)",
  ".updatePriceLists(dataBeforeUpdate.map((data) => { const { price_list_rules: priceListRules = [], ...rest } = data; const updateData = { ...rest, rules: (0, utils_1.buildPriceListRules)(priceListRules), }; return (0, utils_1.convertItemResponseToUpdateRequest)(updateData, selects, relations); }))",
  ".updatePricePreferences(input.selector, input.update)",
  ".updatePriceSets(data.selector, data.update)",
  ".updatePriceSets(data_.price_set_id, { prices })",
  ".updatePriceSets(shippingOptionData.price_set_id, { prices: shippingOptionData.prices, })",
  ".updatePromotionRules(data)",
  ".updatePromotionRules(updatedPromotionRules.map((rule) => ({ id: rule.id, description: rule.description, attribute: rule.attribute, operator: rule.operator, values: rule.values.map((v) => v.value), })))",
  ".updatePromotions(data)",
  ".updatePromotions(dataBeforeUpdate.map((data) => (0, utils_1.convertItemResponseToUpdateRequest)(data, selects, relations)))",
  ".updateReservationItems(data)",
  ".updateReservationItems(dataBeforeUpdate.map((data) => (0, utils_1.convertItemResponseToUpdateRequest)(data, selects, relations)))",
  ".updateReturnItems(data)",
  ".updateReturnItems(dataBeforeUpdate)",
  ".updateReturns(data)",
  ".updateReturns(dataBeforeUpdate)",
  ".updateShippingMethods(data)",
  ".updateShippingMethods(dataBeforeUpdate)",
]
// Every update method the guard wraps on any module (cart, customer, order, payment, ...), not only the cart ones.
const METHODS = guardedUpdateMethods().join("|")

function coreFlowsRoot(): string {
  for (let dir = __dirname; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", "@medusajs", "core-flows", "dist")
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error("@medusajs/core-flows is not installed")
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : p.endsWith(".js") ? [p] : []
  })
}

/** The text of the call starting at `open` (the index of its "("), by balanced parentheses, any depth. */
function callText(text: string, start: number, open: number): string {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++
    else if (text[i] === ")" && --depth === 0) return text.slice(start, i + 1)
  }
  return text.slice(start)
}

function calls(): { found: Set<string>; allMentions: number; matched: number } {
  const found = new Set<string>()
  // Any receiver (this.x_, a destructured service, an alias), arguments nested to any depth.
  const dotted = new RegExp(`\\.(?:${METHODS})\\(`, "g")
  const anyRe = new RegExp(`\\b(?:${METHODS})\\(`, "g")
  let allMentions = 0
  let matched = 0
  for (const file of walk(coreFlowsRoot())) {
    const text = fs.readFileSync(file, "utf8")
    allMentions += [...text.matchAll(anyRe)].length
    for (const m of text.matchAll(dotted)) {
      matched++
      found.add(
        callText(text, m.index!, m.index! + m[0].length - 1)
          .replace(/\s+/g, " ")
          .replace(/\(([A-Za-z_$][\w$]*\.id), \(0, utils_1\.removeUndefined\)\(\{.*\}\)\)$/, "(<id>, {...})")
          .replace(/,\s*$/, ""),
      )
    }
  }
  return { found, allMentions, matched }
}

describe("core-flows write call shapes (every guarded module)", () => {
  it("only uses the update calls the writer guard is verified against", () => {
    expect([...calls().found].sort()).toEqual([...EXPECTED].sort())
  })

  it("finds every call to those methods, so a destructured or aliased call cannot hide", () => {
    const { allMentions, matched } = calls()
    expect(allMentions).toBeGreaterThan(0)
    expect(matched).toBe(allMentions)
  })
})
