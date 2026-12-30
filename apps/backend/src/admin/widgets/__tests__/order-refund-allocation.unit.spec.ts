import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"
import { allocationFromRefund, allocationNote } from "../../../modules/loyalty/lib/refund-allocation"
import { toCents } from "../../../modules/affiliate/lib/money"
import * as refundCeiling from "../../../modules/loyalty/lib/refund-ceiling"
import * as returnReceipts from "../../../modules/loyalty/lib/return-receipts"

const React = require("react")
const { JSDOM } = require("jsdom")
const dom = new JSDOM("<!doctype html><html><body></body></html>")
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })
const { createRoot } = require("react-dom/client")
const { act } = React
const source = transformSync(readFileSync(join(__dirname, "../order-refund-allocation.tsx"), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
}).code
const element = (tag: string) => ({ children, isLoading: _loading, size: _size, weight: _weight, level: _level, ...props }: any) => React.createElement(tag, props, children)
const ui = { Button: element("button"), Container: element("div"), Heading: element("h2"), Input: element("input"), Label: element("label"), Text: element("p") }
type Posted = { tab: string; key: string; body: any; respond: (code?: string, extra?: any) => void; loseResponse: () => void }
type Tab = { host: HTMLDivElement; window: any; root: any; render: () => void; storage: any; navigator: any }
let saved: Map<string, string>
let tabs: Tab[]
let events: Array<() => void>
let posted: Posted[]
let refunds: Map<string, number>
let nextKey: number
let locks: Map<string, Promise<unknown>>
let order: any
let rounds: any[] | undefined

// Each mounted widget has a separate tab global and storage-event delivery queue.
// Refund requests commit by key immediately, with independently deferred responses.
async function openTab(name: string) {
  const data = { order }
  const tabWindow = new JSDOM("", { url: "https://example.com/app" }).window
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const oldValue = saved.get(key) ?? null
      saved.set(key, value)
      broadcast(key, oldValue, value)
    },
    removeItem: (key: string) => {
      const oldValue = saved.get(key) ?? null
      saved.delete(key)
      broadcast(key, oldValue, null)
    },
  }
  function broadcast(key: string, oldValue: string | null, newValue: string | null) {
    for (const tab of tabs) {
      if (tab.window !== tabWindow) events.push(() => tab.window.dispatchEvent(new tab.window.StorageEvent("storage", { key, oldValue, newValue })))
    }
  }
  const navigator = { locks: { request: (name: string, run: () => unknown) => {
    const result = (locks.get(name) ?? Promise.resolve()).then(run)
    locks.set(name, result.catch(() => {}))
    return result
  } } }
  const fetch = (path: string, init: RequestInit) => {
    if (!init.method && path.includes("/changes?")) return Promise.resolve({ ok: true, json: async () => ({ order_changes: rounds }) })
    // The friend-referral hint (staff only): an order with no friend claim.
    if (!init.method && path.includes("/admin/loyalty/friends/orders/")) return Promise.resolve({ ok: true, json: async () => ({ claim: null }) })
    if (!init.method) {
      const fields = new URL(path, "https://example.com").searchParams.get("fields")!.split(",")
      // Mirror the serialized order response: unrequested raw fields never reach the widget.
      const response = JSON.parse(JSON.stringify(data))
      for (const collection of response.order.payment_collections ?? []) {
        for (const payment of collection.payments ?? []) {
          for (const relation of ["captures", "refunds"]) {
            if (!fields.includes(`payment_collections.payments.${relation}.raw_amount`)) {
              for (const amount of payment[relation] ?? []) delete amount.raw_amount
            }
          }
        }
      }
      return Promise.resolve({ ok: true, json: async () => response })
    }
    const clearing = path.endsWith("/refund/clear-unconfirmed")
    const key = clearing ? "clear" : new Headers(init.headers).get("Idempotency-Key")!
    const body = JSON.parse(String(init.body))
    if (!clearing && !refunds.has(key)) refunds.set(key, body.amount)
    return new Promise((resolve, reject) => posted.push({ tab: name, key, body,
      respond: (code, extra) => resolve({ ok: !code, json: async () => code ? { code, message: extra?.message ?? "Refund refused" } : (extra ?? {}) }),
      loseResponse: () => reject(new Error("Response lost")),
    }))
  }
  const component = { exports: {} as any }
  new Function("require", "module", "exports", "window", "localStorage", "navigator", "fetch", "crypto", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    if (id === "@medusajs/admin-sdk") return { defineWidgetConfig: (value: any) => value }
    if (id === "../lib/staff-api") return { useStaffMe: () => ({ can: () => true }) }
    if (id === "@tanstack/react-query") return { useQueryClient: () => ({ invalidateQueries: () => {} }), useQuery: ({ queryFn }: any) => {
      const [result, setResult] = React.useState(undefined)
      React.useEffect(() => { queryFn().then(setResult) }, [])
      return { data: result }
    } }
    if (id === "../../modules/loyalty/lib/refund-allocation") return { allocationFromRefund, allocationNote }
    if (id === "../../modules/affiliate/lib/money") return { toCents }
    if (id === "../lib/friend-rewards-words") return require("../../lib/friend-rewards-words")
    if (id === "../../modules/loyalty/lib/refund-ceiling") return refundCeiling
    if (id === "../../modules/loyalty/lib/return-receipts") return returnReceipts
    return require(id)
  }, component, component.exports, tabWindow, storage, navigator, fetch, { randomUUID: () => `operation_${++nextKey}` })
  const host = document.createElement("div")
  document.body.append(host)
  const tab: Tab = { host, window: tabWindow, storage, navigator, root: createRoot(host), render() {
    this.root.render(React.createElement(component.exports.default, { data: { id: "order_fixture" } }))
  } }
  tabs.push(tab)
  await act(async () => tab.render())
  return tab
}
async function deliverStorage() {
  await act(async () => { for (const event of events.splice(0)) event() })
}
function form(tab: Tab, index = 0) { return tab.host.querySelectorAll("form")[index] }
async function enter(tab: Tab, value = "10", index = 0) {
  const input = form(tab, index).querySelector("input")!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
  })
}
async function submit(tab: Tab, index = 0) {
  expect(form(tab, index).querySelector("button")!.disabled).toBe(false)
  await act(async () => form(tab, index).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })))
}
function stored() { return JSON.parse(saved.get("staff-refund-order:order_fixture") ?? "null") }
beforeEach(() => {
  saved = new Map(); tabs = []; events = []; posted = []; refunds = new Map(); nextKey = 0; locks = new Map(); rounds = []
  order = { currency_code: "usd", status: "pending", returns: [], payment_collections: [{ payments: [{ id: "pay_fixture", captures: [{ amount: 100 }], refunds: [] }] }] }
})
afterEach(async () => {
  for (const tab of tabs) {
    await act(async () => tab.root.unmount())
    tab.host.remove()
    tab.window.close()
  }
})

it("shows everything that came back on a return, over all rounds, and no number before it is known", async () => {
  order.returns = [{ id: "return_1", display_id: 1, canceled_at: null, items: [{ id: "back_1", item_id: "line_a", quantity: 4, received_quantity: 1, item: { title: "Example product" } }] }]
  const round = (quantity: number, action = "RECEIVE_RETURN_ITEM") => ({ return_id: "return_1", actions: [{ action, details: { reference_id: "line_a", quantity } }] })
  rounds = [round(2), round(1, "RECEIVE_DAMAGED_RETURN_ITEM")]
  expect(form(await openTab("A")).textContent).toContain("Example product (3 of 4 received)")
  rounds = undefined
  expect(form(await openTab("B")).textContent).toContain("Example product (… of 4 received)")
})

it.each(["success", "refund_not_started"])("keeps K2 after a delayed K1 %s in another tab and reloads the same retry", async (outcome) => {
  const a = await openTab("A")
  const b = await openTab("B")
  await enter(a); await enter(b)
  await submit(a); await submit(b)
  expect(posted[1].key).toBe(posted[0].key)
  await act(async () => posted[0].respond())
  await enter(a); await submit(a)
  const second = posted[2]
  expect(second.key).not.toBe(posted[0].key)
  await act(async () => second.loseResponse())
  await act(async () => posted[1].respond(outcome === "success" ? undefined : outcome))
  expect(stored()?.key).toBe(second.key)
  await deliverStorage()
  expect(form(b).querySelector("button")!.textContent).toBe("Retry refund $10.00")
  const reloaded = await openTab("A-reloaded")
  await submit(reloaded)
  expect(posted[3]).toMatchObject({ key: second.key, body: second.body })
  expect([...refunds.values()].reduce((sum, amount) => sum + amount, 0)).toBe(20)
})

it("synchronizes a pending refund, its exact amounts and its removal into another tab", async () => {
  const a = await openTab("A")
  const b = await openTab("B")
  await enter(b, "25")
  await enter(a); await submit(a)
  await deliverStorage()
  expect(form(b).querySelector("input")!.value).toBe("10")
  expect(form(b).querySelector("input")!.disabled).toBe(true)
  expect(form(b).querySelector("button")!.textContent).toBe("Retry refund $10.00")
  await act(async () => posted[0].respond())
  await deliverStorage()
  expect(form(b).querySelector("input")!.disabled).toBe(false)
  expect(form(b).querySelector("input")!.value).toBe("0")
})

it("never saves stale K1 over K2 when storage events have not arrived yet", async () => {
  const a = await openTab("A")
  const b = await openTab("B")
  await enter(a); await enter(b)
  await submit(a); await submit(b)
  await act(async () => posted[1].loseResponse())
  await act(async () => posted[0].respond())
  await enter(a, "15"); await submit(a)
  const second = posted[2]
  await submit(b)
  expect(stored()?.key).toBe(second.key)
  expect(posted[3]).toMatchObject({ key: second.key, body: second.body })
  await deliverStorage()
  expect(form(b).querySelector("input")!.value).toBe("15")
})

it("admits only one operation when two tabs submit together before receiving storage events", async () => {
  const a = await openTab("A")
  const b = await openTab("B")
  await enter(a); await enter(b, "15")
  await act(async () => {
    for (const tab of [a, b]) form(tab).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
  })
  expect(posted).toHaveLength(2)
  expect(posted[1]).toMatchObject({ key: posted[0].key, body: posted[0].body })
  expect(refunds.size).toBe(1)
})

it("blocks a new refund on another payment of the same order across tabs", async () => {
  order.payment_collections[0].payments.push({ id: "pay_other", captures: [{ amount: 100 }], refunds: [] })
  const a = await openTab("A")
  const b = await openTab("B")
  await enter(a); await enter(b, "15", 1)
  await act(async () => {
    form(a).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    form(b, 1).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
  })
  expect(posted).toHaveLength(1)
  expect(saved.size).toBe(1)
  await deliverStorage()
  expect(form(b, 1).querySelector("button")!.disabled).toBe(true)
  expect(form(b, 1).textContent).toContain("Another payment on this order")
})

it("keeps the order blocked even when the other tab has a stale payment list", async () => {
  const a = await openTab("A")
  order = { ...order, payment_collections: [{ payments: [...order.payment_collections[0].payments,
    { id: "pay_new", captures: [{ amount: 100 }], refunds: [] },
  ] }] }
  const b = await openTab("B")
  await enter(a)
  await enter(b, "15", 1); await submit(b, 1)
  // A has not received an event or fetched the newly captured payment yet.
  await submit(a)
  expect(posted).toHaveLength(1)
  await deliverStorage()
  expect(form(a).querySelector("button")!.disabled).toBe(true)
  expect(form(a).textContent).toContain("Another payment on this order")
})

it("adopts a legacy payment-keyed retry without changing its key or request", async () => {
  const legacy = { key: "legacy_operation", body: { amount: 10, note: "Saved allocation request" },
    values: { items: "10", shipping: "0", tax: "0" }, links: {},
  }
  saved.set("staff-refund:pay_fixture", JSON.stringify(legacy))
  const tab = await openTab("A")
  await submit(tab)
  expect(posted[0]).toMatchObject({ key: legacy.key, body: legacy.body })
  expect(JSON.parse(saved.get("staff-refund-order:order_fixture") ?? "null")).toMatchObject({ ...legacy, paymentId: "pay_fixture" })
  await act(async () => posted[0].respond())
  expect(saved.size).toBe(0)
})

it("does not turn a stale retry click into a fresh refund after another tab confirms it", async () => {
  const a = await openTab("A")
  const b = await openTab("B")
  await enter(a); await enter(b)
  await submit(a); await submit(b)
  await act(async () => posted[1].loseResponse())
  await act(async () => posted[0].respond())
  await submit(b)
  expect(posted).toHaveLength(2)
  expect(saved.size).toBe(0)
  expect(form(b).querySelector("input")!.disabled).toBe(false)
})

it("retains an uncertain request and allows correction only after its own preflight refusal", async () => {
  const tab = await openTab("A")
  await enter(tab); await submit(tab)
  const original = stored()
  await act(async () => posted[0].loseResponse())
  expect(stored()).toEqual(original)
  await submit(tab)
  expect(posted[1]).toMatchObject({ key: original.key, body: original.body })
  await act(async () => posted[1].respond("refund_not_started"))
  expect(saved.size).toBe(0)
  expect(form(tab).querySelector("input")!.disabled).toBe(false)
  await enter(tab, "15"); await submit(tab)
  expect(posted[2].key).not.toBe(original.key)
  expect(posted[2].body.amount).toBe(15)
})

it.each(["lock", "read", "write"])("sends no refund when safe storage %s is unavailable", async (failure) => {
  const tab = await openTab("A")
  await enter(tab)
  if (failure === "lock") tab.navigator.locks = undefined
  else jest.spyOn(tab.storage, failure === "read" ? "getItem" : "setItem").mockImplementation(() => { throw new Error("Storage unavailable") })
  await submit(tab)
  expect(posted).toHaveLength(0)
  expect(saved.size).toBe(0)
  expect(form(tab).querySelector("[role=alert]")).not.toBeNull()
})

const CLEAR_LABEL = "Clear unconfirmed refund (check the gateway first)"
const buttonNamed = (tab: Tab, text: string) => [...tab.host.querySelectorAll("button")].find((row) => row.textContent === text) as HTMLButtonElement | undefined
async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined()
  await act(async () => button!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })))
}

describe("clearing an unconfirmed refund", () => {
  async function blockedTab() {
    const tab = await openTab("A")
    await enter(tab); await submit(tab)
    await act(async () => posted[0].loseResponse())
    // A retry the server answers with the uncertain-outcome code reveals the escape hatch.
    expect(buttonNamed(tab, CLEAR_LABEL)).toBeUndefined()
    await submit(tab)
    await act(async () => posted[1].respond("refund_unconfirmed"))
    return tab
  }
  async function writeNote(tab: Tab, value: string) {
    const input = tab.host.querySelector("[role=group] input") as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    })
  }

  it("shows the action only on the blocked state and needs a confirm step with a written reason", async () => {
    const tab = await blockedTab()
    await click(buttonNamed(tab, CLEAR_LABEL))
    expect(posted).toHaveLength(2)
    expect(buttonNamed(tab, "Confirm: clear it")!.disabled).toBe(true)
    await writeNote(tab, "ok")
    expect(buttonNamed(tab, "Confirm: clear it")!.disabled).toBe(true)
    await click(buttonNamed(tab, "Cancel"))
    expect(buttonNamed(tab, CLEAR_LABEL)).toBeDefined()
    expect(posted).toHaveLength(2)
    expect(stored()).not.toBeNull()
  })

  it("clears the saved record after the server clears the intent, so a new refund can start", async () => {
    const tab = await blockedTab()
    const original = stored()
    await click(buttonNamed(tab, CLEAR_LABEL))
    await writeNote(tab, "Gateway shows no refund")
    await click(buttonNamed(tab, "Confirm: clear it"))
    expect(posted[2]).toMatchObject({ key: "clear", body: { note: "Gateway shows no refund" } })
    await act(async () => posted[2].respond())
    expect(saved.size).toBe(0)
    expect(buttonNamed(tab, CLEAR_LABEL)).toBeUndefined()
    expect(form(tab).querySelector("input")!.disabled).toBe(false)
    await enter(tab, "15"); await submit(tab)
    expect(posted[3].key).not.toBe(original.key)
    expect(posted[3].body.amount).toBe(15)
  })

  it("keeps the saved record when the server refuses to clear", async () => {
    const tab = await blockedTab()
    const original = stored()
    await click(buttonNamed(tab, CLEAR_LABEL))
    await writeNote(tab, "Gateway shows no refund")
    await click(buttonNamed(tab, "Confirm: clear it"))
    await act(async () => posted[2].respond("refund_unconfirmed"))
    expect(stored()).toEqual(original)
    expect(tab.host.querySelector("[role=alert]")).not.toBeNull()
  })

  describe("finishing a recorded refund", () => {
    const FINISH_LABEL = "Finish recorded refund (check the gateway first)"
    async function recordedTab() {
      const tab = await openTab("A")
      await enter(tab); await submit(tab)
      await act(async () => posted[0].loseResponse())
      await submit(tab)
      await act(async () => posted[1].respond("refund_recorded_unconfirmed"))
      return tab
    }

    it("offers Finish recorded refund, adopts, replays the same key and drops the saved record", async () => {
      const tab = await recordedTab()
      const original = stored()
      expect(buttonNamed(tab, CLEAR_LABEL)).toBeUndefined()
      await click(buttonNamed(tab, FINISH_LABEL))
      await writeNote(tab, "Gateway shows the refund was sent")
      await click(buttonNamed(tab, "Confirm: finish recorded refund"))
      expect(posted[2]).toMatchObject({ key: "clear", body: { note: "Gateway shows the refund was sent" } })
      await act(async () => posted[2].respond(undefined, { cleared: 0, adopted: 1 }))
      // The same operation key is replayed, so the server books it without another provider call.
      expect(posted[3].key).toBe(original.key)
      expect(posted[3].body).toEqual(original.body)
      expect(stored()).toEqual(original)
      await act(async () => posted[3].respond())
      expect(saved.size).toBe(0)
      expect(tab.host.textContent).toContain("Refund recorded")
    })

    it("keeps the saved record when the replay fails after adoption", async () => {
      const tab = await recordedTab()
      const original = stored()
      await click(buttonNamed(tab, FINISH_LABEL))
      await writeNote(tab, "Gateway shows the refund was sent")
      await click(buttonNamed(tab, "Confirm: finish recorded refund"))
      await act(async () => posted[2].respond(undefined, { cleared: 0, adopted: 1 }))
      await act(async () => posted[3].loseResponse())
      expect(stored()).toEqual(original)
      expect(tab.host.querySelector("[role=alert]")).not.toBeNull()
      // Adoption is done: the confirm step is gone at once, so the user finishes with Retry refund.
      expect(buttonNamed(tab, FINISH_LABEL)).toBeUndefined()
      expect(buttonNamed(tab, "Confirm: finish recorded refund")).toBeUndefined()
      expect(tab.host.textContent).toContain("Retry refund")
    })

    it("treats a 'no unconfirmed refund' answer as already adopted and replays the same key", async () => {
      const tab = await recordedTab()
      const original = stored()
      await click(buttonNamed(tab, FINISH_LABEL))
      await writeNote(tab, "Gateway shows the refund was sent")
      await click(buttonNamed(tab, "Confirm: finish recorded refund"))
      await act(async () => posted[2].respond("not_allowed", { message: "This payment has no unconfirmed refund to clear." }))
      expect(posted[3].key).toBe(original.key)
      expect(posted[3].body).toEqual(original.body)
      await act(async () => posted[3].respond())
      expect(saved.size).toBe(0)
      expect(tab.host.textContent).toContain("Refund recorded")
    })
  })
})

describe("refund limit uses the server's exact ceiling", () => {
  const allocated = (id: string, amount: number) => ({ id, amount,
    metadata: { rewards_allocation: { items_cents: toCents(amount), shipping_cents: 0, tax_cents: 0, return_links: [] } } })
  const button = (tab: Tab) => form(tab).querySelector("button")!

  it("shows the form for a serialized 20-decimal capture residue and allows 0.01", async () => {
    order.payment_collections[0].payments[0].captures = [{ amount: 28.97, raw_amount: { value: "28.97000000000000000001", precision: 20 } }]
    order.payment_collections[0].payments[0].refunds = [{ ...allocated("ref_1", 28.97), raw_amount: { value: "28.97", precision: 20 } }]
    const tab = await openTab("A")
    expect(tab.host.querySelectorAll("form")).toHaveLength(1)
    expect(form(tab).textContent).toContain("$0.01 remaining on payment")
    await enter(tab, "0.02")
    expect(button(tab).disabled).toBe(true)
    await enter(tab, "0.01")
    await submit(tab)
    expect(posted[0].body.amount).toBe(0.01)
    await act(async () => posted[0].respond())
  })

  it("hides the form when the serialized raw refund exactly settles the capture", async () => {
    const raw = { value: "28.97000000000000000001", precision: 20 }
    order.payment_collections[0].payments[0].captures = [{ amount: 28.97, raw_amount: raw }]
    order.payment_collections[0].payments[0].refunds = [{ ...allocated("ref_1", 28.97), raw_amount: raw }]
    const tab = await openTab("A")
    expect(tab.host.querySelectorAll("form")).toHaveLength(0)
  })

  it("allows 20.01 on two 10.004 captures, then 0.02 after a 19.99 refund", async () => {
    order.payment_collections[0].payments[0].captures = [{ amount: 10.004 }, { amount: 10.004 }]
    const a = await openTab("A")
    expect(form(a).textContent).toContain("$20.01 remaining on payment")
    await enter(a, "20.02")
    expect(button(a).disabled).toBe(true)
    await enter(a, "20.01")
    await submit(a)
    expect(posted[0].body.amount).toBe(20.01)

    order.payment_collections[0].payments[0].refunds = [allocated("ref_1", 19.99)]
    // The first refund was confirmed; a fresh tab reads the new balance.
    saved.clear()
    const b = await openTab("B")
    const index = b.host.querySelectorAll("form").length - 1
    expect(form(b, index).textContent).toContain("$0.02 remaining on payment")
    await enter(b, "0.03", index)
    expect(form(b, index).querySelector("button")!.disabled).toBe(true)
    await enter(b, "0.02", index)
    expect(form(b, index).querySelector("button")!.disabled).toBe(false)
  })

  it("shows the form for a 0.002 residue and allows 0.01", async () => {
    order.payment_collections[0].payments[0].captures = [{ amount: 10.002 }]
    order.payment_collections[0].payments[0].refunds = [allocated("ref_1", 10)]
    const a = await openTab("A")
    expect(a.host.querySelectorAll("form")).toHaveLength(1)
    expect(form(a).textContent).toContain("$0.01 remaining on payment")
    await enter(a, "0.02")
    expect(button(a).disabled).toBe(true)
    await enter(a, "0.01")
    await submit(a)
    expect(posted[0].body.amount).toBe(0.01)
  })

  it("hides the form once the exact balance is zero and keeps whole cents unchanged", async () => {
    order.payment_collections[0].payments[0].captures = [{ amount: 10.002 }]
    order.payment_collections[0].payments[0].refunds = [allocated("ref_1", 10), { id: "ref_2", amount: 0.002, metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 0, tax_cents: 0, return_links: [] } } }]
    const a = await openTab("A")
    expect(a.host.querySelectorAll("form")).toHaveLength(0)
    order = { currency_code: "usd", status: "pending", returns: [], payment_collections: [{ payments: [{ id: "pay_fixture", captures: [{ amount: 100 }], refunds: [allocated("ref_3", 25.5)] }] }] }
    const b = await openTab("B")
    expect(form(b).textContent).toContain("$74.50 remaining on payment")
    await enter(b, "74.51")
    expect(button(b).disabled).toBe(true)
    await enter(b, "74.50")
    expect(button(b).disabled).toBe(false)
  })
})
