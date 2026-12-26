import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import OrderRefundAllocationWidget from "../order-refund-allocation"
import { allocationFromRefund } from "../../../modules/loyalty/lib/refund-allocation"

const wait = () => new Promise((resolve) => setTimeout(resolve, 30))
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message) }
const posted: Array<{ path: string; body: any; key: string | null }> = []
let fail = false
let failCode: string | undefined
let loadedOrderPath = ""
let order = {
  currency_code: "usd", status: "pending",
  returns: [{ id: "return_fixture", display_id: 1, canceled_at: null, items: [{ id: "return_a", item_id: "item_a", quantity: 3, received_quantity: 1, item: { title: "Catalog item", variant_title: "Small pack", variant_sku: "EXAMPLE-SMALL" } }, { id: "return_b", item_id: "item_b", quantity: 1, received_quantity: 1, item: { title: "Catalog item", variant_title: "Large pack", variant_sku: "EXAMPLE-LARGE" } }] }],
  payment_collections: [{ payments: [{ id: "pay_fixture",
    captures: [{ amount: 82.99 }], refunds: [] as any[],
  }] }],
}
window.fetch = async (input, init) => {
  const path = String(input)
  if (path === "/admin/staff/me") return new Response(JSON.stringify({ permissions: ["payments.refund"] }))
  if (init?.method === "POST") {
    const body = JSON.parse(String(init.body))
    posted.push({ path, body, key: new Headers(init.headers).get("Idempotency-Key") })
    return new Response(JSON.stringify(fail ? { message: "Allocation exceeds remaining shipping", code: failCode } : { complete: true }), { status: fail ? 400 : 200 })
  }
  if (path.includes("/changes?")) return new Response(JSON.stringify({ order_changes: [1, 1].map((quantity) => ({ return_id: "return_fixture", actions: [{ action: "RECEIVE_RETURN_ITEM", details: { reference_id: "item_a", quantity } }] })) }))
  loadedOrderPath = path
  return new Response(JSON.stringify({ order }))
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const root = createRoot(document.getElementById("root")!)
root.render(<QueryClientProvider client={client}><OrderRefundAllocationWidget data={{ id: "order_fixture" } as never} /></QueryClientProvider>)

async function ready() {
  for (let count = 0; count < 100; count++) {
    if (document.querySelector("input")) return
    await wait()
  }
  throw new Error("Refund form did not load")
}
function fill(index: number, value: string) {
  const input = document.querySelectorAll("input")[index]
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}
async function fillValues(items: string, shipping: string, tax: string) {
  fill(0, items); await wait()
  fill(1, shipping); await wait()
  fill(2, tax); await wait()
}

Object.assign(window, {
  refundReady: ready,
  async runRefundFormRegression() {
    await ready()
    assert(loadedOrderPath.includes("returns.items.item.variant_title") && loadedOrderPath.includes("returns.items.item.variant_sku"), "Loads recorded variant and SKU fields for attribution")
    assert(loadedOrderPath.includes("returns.items.*,"), "Asks for whole return lines, so the received quantities are filled in")
    const labels = [...document.querySelectorAll("label")].map((label) => label.textContent)
    assert(labels.some((label) => label?.includes("Small pack") && label.includes("EXAMPLE-SMALL")), "Identifies the small variant return by its recorded variant and SKU")
    assert(labels.some((label) => label?.includes("Large pack") && label.includes("EXAMPLE-LARGE")), "Distinguishes the other variant of the same product")
    const received = () => document.body.textContent?.includes("EXAMPLE-SMALL (2 of 3 received)")
    for (let count = 0; count < 100 && !received(); count++) await wait()
    assert(received(), "Shows everything that came back on a return, over all rounds")
    await fillValues("50", "0", "0")
    const linkedInput = document.querySelector<HTMLInputElement>("input[data-return-item-id=return_a]")
    assert(linkedInput, "Offers attribution to the recorded return line")
    const fillLink = async (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(linkedInput, value)
      linkedInput!.dispatchEvent(new Event("input", { bubbles: true }))
      await wait()
    }
    await fillLink("10")
    const button = document.querySelector<HTMLButtonElement>("button[type=submit]")!
    assert(button.textContent === "Refund $50.00", "Shows the exact item-only refund total")
    button.click(); await wait(); await wait()
    assert(posted.length === 1 && posted[0].body.amount === 50, "Submits one item-only refund")
    assert(allocationFromRefund({ note: posted[0].body.note }, 5000).shipping_cents === 0, "Keeps original shipping out of the item refund")
    const linked = allocationFromRefund({ note: posted[0].body.note }, 5000)
    assert(linked.return_links?.[0].return_item_id === "return_a" && linked.return_links[0].amount_cents === 1000, "Persists only the explicit partial overlap")
    await fillValues("50", "12.99", "10")
    button.click(); await wait(); await wait()
    assert(posted[1].body.amount === 72.99, "Submits the mixed total exactly")
    const allocation = allocationFromRefund({ note: posted[1].body.note }, 7299)
    assert(allocation.items_cents === 5000 && allocation.shipping_cents === 1299 && allocation.tax_cents === 1000, "Preserves every refund component")
    assert(allocation.return_links?.length === 0, "Explicitly declares independent item money after form reset")
    await fillValues("10", "0", "0")
    await fillLink("10.01")
    assert(button.disabled, "Blocks overlap above refunded item money")
    await fillLink("0.001")
    assert(button.disabled, "Blocks fractional cents in return attribution")
    await fillLink("0")
    await fillValues("100", "0", "0")
    assert(button.disabled, "Blocks amounts above captured cash")
    await fillValues("50.001", "0", "0")
    assert(button.disabled, "Blocks fractional cents")
    await fillValues("50", "0", "0")
    fail = true
    button.click(); await wait(); await wait()
    assert(document.querySelector("[role=alert]")?.textContent?.includes("Allocation exceeds"), "Keeps validation errors visible")
    assert(document.querySelector<HTMLInputElement>("input")!.value === "50", "Preserves inputs after an error")
    const uncertain = posted[posted.length - 1]
    assert(!!uncertain.key, "Sends a durable operation key with the refund")
    assert(document.querySelector<HTMLInputElement>("input")!.disabled, "Keeps uncertain refund contents fixed")
    root.render(<QueryClientProvider client={client}><OrderRefundAllocationWidget key="restored" data={{ id: "order_fixture" } as never} /></QueryClientProvider>)
    await wait(); await wait()
    assert(document.querySelector<HTMLButtonElement>("button[type=submit]")!.textContent?.includes("Retry refund"), "Restores the pending refund after a remount")
    fail = false
    document.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); await wait(); await wait()
    const retry = posted[posted.length - 1]
    assert(retry.key === uncertain.key && JSON.stringify(retry.body) === JSON.stringify(uncertain.body), "Retries exactly the saved request and key after a lost response")
    assert(!localStorage.getItem("staff-refund-order:order_fixture"), "Clears the pending operation only after success")
    assert(posted[0].key !== posted[1].key, "Uses a fresh key for a distinct successful refund")
    await fillValues("50", "0", "0")
    fail = true; failCode = "refund_not_started"
    document.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); await wait(); await wait()
    assert(!document.querySelector<HTMLInputElement>("input")!.disabled, "Allows correction after a definitive refusal before the refund started")
    assert(!localStorage.getItem("staff-refund-order:order_fixture"), "Clears a definitively unsent operation")
    fail = false; failCode = undefined
    order = { ...order, payment_collections: [{ payments: [{ id: "pay_fixture", captures: [{ amount: 82.99 }], refunds: [{ id: "refund_fixture", amount: 50 }] }] }] }
    await client.invalidateQueries({ queryKey: ["refund-allocation-order"] }); await wait()
    await fillValues("50", "0", "0")
    document.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); await wait(); await wait()
    const last = posted[posted.length - 1]
    assert(last.path.endsWith("/refunds/refund_fixture/allocation") && last.body.items_cents === 5000, "Records a historical allocation without requesting a cash refund")
    order = { ...order, payment_collections: [{ payments: [{ id: "pay_fixture", captures: [{ amount: 82.99 }], refunds: [{ id: "refund_legacy", amount: 25, metadata: { rewards_allocation: { items_cents: 2500, shipping_cents: 0, tax_cents: 0 } } }] }] }] }
    await client.invalidateQueries({ queryKey: ["refund-allocation-order"] }); await wait()
    const fields = document.querySelectorAll<HTMLInputElement>("input")
    assert(fields[0].value === "25.00" && fields[0].disabled && fields[1].disabled && fields[2].disabled, "Locks original totals when completing legacy attribution")
    const legacyLink = document.querySelector<HTMLInputElement>("input[data-return-item-id=return_a]")!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(legacyLink, "25")
    legacyLink.dispatchEvent(new Event("input", { bubbles: true })); await wait()
    document.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); await wait(); await wait()
    const completed = posted[posted.length - 1]
    assert(completed.path.endsWith("/refunds/refund_legacy/allocation") && completed.body.return_links[0].amount_cents === 2500, "Completes historical overlap without moving cash")
    order = { ...order, returns: [], payment_collections: [{ payments: [{ id: "pay_fixture", captures: [{ amount: 82.99 }], refunds: [{ id: "refund_gap", amount: 25 }] }] }] }
    await client.invalidateQueries({ queryKey: ["refund-allocation-order"] }); await wait()
    const finalForm = [...document.querySelectorAll<HTMLFormElement>("form")].find((form) => form.textContent?.includes("$57.99 remaining"))!
    assert(finalForm, "Offers the final cash refund despite an earlier unattributed refund")
    const finalFields = finalForm.querySelectorAll<HTMLInputElement>("input")
    for (const [index, value] of ["35", "12.99", "10"].entries()) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(finalFields[index], value)
      finalFields[index].dispatchEvent(new Event("input", { bubbles: true })); await wait()
    }
    const finalButton = finalForm.querySelector<HTMLButtonElement>("button[type=submit]")!
    assert(!finalButton.disabled && finalButton.textContent === "Refund $57.99", "Allows the exact remaining cash refund")
    finalButton.click(); await wait(); await wait()
    const final = posted[posted.length - 1]
    assert(final.path.endsWith("/refund") && final.body.amount === 57.99, "Submits remaining cash through the refund route")
    const finalAllocation = allocationFromRefund({ note: final.body.note }, 5799)
    assert(finalAllocation.items_cents === 3500 && finalAllocation.shipping_cents === 1299 && finalAllocation.tax_cents === 1000 && finalAllocation.return_links?.length === 0, "Preserves the explicit final allocation with no return overlap")
    assert(finalForm.textContent?.includes("Refund recorded"), "Shows successful final refund submission")
    return { assertions: 34, calls: posted.length }
  },
})
