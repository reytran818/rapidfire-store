/** @jest-environment jsdom */
// The page a shopper comes back to from Main Store. It may only repeat what the backend says, and never call a payment failed
// that may have gone through.
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { checkMainStoreOrder } from "@lib/bag/actions"
import { clearBagSnapshot } from "@lib/bag/snapshot"
import { signInAgain } from "@lib/data/customer"
import PaymentReturn from "../index"

let settled: { cart?: { items: object[] } | null; unresolved: boolean }
const changed = new Set<() => void>()
jest.mock("@lib/bag/actions", () => ({
  checkMainStoreOrder: jest.fn(),
  cartSettlement: { subscribe: (listener: () => void) => { changed.add(listener); return () => changed.delete(listener) }, getSnapshot: () => settled, getServerSnapshot: () => settled },
}))
jest.mock("@lib/bag/snapshot", () => ({ clearBagSnapshot: jest.fn() }))
jest.mock("@lib/data/customer", () => ({ signInAgain: jest.fn(async () => undefined) }))
jest.mock("next/navigation", () => ({ ...jest.requireActual("next/navigation"), usePathname: () => "/us/checkout/return" }))
jest.mock("@modules/common/components/localized-client-link/outer", () => function LinkMock({ href, children, ...props }: { href: string; children?: React.ReactNode }) {
  return <a href={`/us${href}`} {...props}>{children}</a>
})

type Answer = Parameters<Parameters<typeof checkMainStoreOrder>[1]>[0]
const check = jest.mocked(checkMainStoreOrder)
/** One answer per check; the last one stays. */
const answers = (...list: Array<Answer | Answer["state"] | Error>) =>
  check.mockImplementation(async (_country, onResult) => {
    const next = list.length > 1 ? list.shift()! : list[0]
    if (next instanceof Error) throw next
    const answer = next && typeof next === "object" ? next : { state: next }
    onResult(answer)
    return answer
  })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  jest.clearAllMocks()
  settled = { unresolved: false }
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); jest.useRealTimers() })
const open = () => act(async () => root.render(<PaymentReturn countryCode="us" />))
const wait = (ms = 5000) => act(async () => { jest.advanceTimersByTime(ms) })
const page = () => host.querySelector<HTMLElement>('[data-testid="payment-return"]')!
const id = (name: string) => host.querySelector<HTMLElement>(`[data-testid="payment-return-${name}"]`)
const links = () => Array.from(host.querySelectorAll("a")).map((link) => [link.textContent, link.getAttribute("href")])

it("confirms an order that the main store has placed, and empties the cart that this browser remembers", async () => {
  answers("paid")
  await open()
  expect(page().dataset.state).toBe("paid")
  expect(host.querySelector('[role="status"]')!.textContent).toContain("Your order is confirmed.")
  expect(clearBagSnapshot).toHaveBeenCalledTimes(1)
  expect(links()).toEqual([["Back to the menu", "/us/store"]])
  await wait(60_000)
  expect(check).toHaveBeenCalledTimes(1)
})

it("says what is left in the cart after the order, once the cart was read again", async () => {
  const settle = (next: typeof settled) => act(async () => { settled = next; changed.forEach((listener) => listener()) })
  // The paid cart is still what this page knows, until the answer after the check.
  settled = { cart: { items: [{}, {}] }, unresolved: true }
  answers("paid")
  await open()
  expect(check).toHaveBeenCalledWith("us", expect.any(Function))
  expect(links()).toEqual([["Back to the menu", "/us/store"]])
  await settle({ cart: { items: [{}] }, unresolved: false })
  expect(host.querySelector('[role="status"]')!.textContent).toContain("What you added since is in your cart. It is not part of this order.")
  expect(links()).toEqual([["Go to your cart", "/us/cart"], ["Back to the menu", "/us/store"]])
  await settle({ cart: null, unresolved: false })
  expect(links()).toEqual([["Back to the menu", "/us/store"]])
})

// Moving it can fail for a moment. Until it has worked, the cart of this browser is the paid one, and that one is part of the order.
it("asks again while what was added since has no cart of its own, and says so", async () => {
  settled = { cart: { items: [{}, {}] }, unresolved: false }
  answers({ state: "paid", added: "waiting" }, { state: "paid", added: "waiting" }, null, "paid")
  await open()
  const said = () => host.querySelector('[role="status"]')!.textContent
  expect(page().dataset.state).toBe("paid")
  expect(said()).toMatch(/Your order is confirmed\..*We could not move what you added since to a new cart yet\. Please check again in a minute\.$/)
  expect(said()).not.toContain("is in your cart")
  expect(id("check")!.textContent).toBe("Check again")
  expect(links()).toEqual([["Back to the menu", "/us/store"]])
  await wait()
  expect(check).toHaveBeenCalledTimes(2)
  await wait()
  // No answer this time. The order is what it was.
  expect(page().dataset.state).toBe("paid")
  expect(said()).toContain("We could not move")
  await wait()
  expect(check).toHaveBeenCalledTimes(4)
  expect(said()).toContain("What you added since is in your cart. It is not part of this order.")
  expect(said()).not.toContain("We could not move")
  expect(id("check")).toBeNull()
  expect(links()).toEqual([["Go to your cart", "/us/cart"], ["Back to the menu", "/us/store"]])
  await wait(60_000)
  expect(check).toHaveBeenCalledTimes(4)
})

// The page after the payment was open in two tabs, or the cart page led to it once more, and the other one could move it.
it("takes that back when another page of this browser has moved it", async () => {
  settled = { cart: { items: [{}] }, unresolved: false }
  answers({ state: "paid", added: "waiting" }, "gone")
  await open()
  await wait()
  expect(page().dataset.state).toBe("paid")
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(/Your order is confirmed\..*What you added since is in your cart\. It is not part of this order\.$/)
  expect(id("check")).toBeNull()
  await wait(60_000)
  expect(check).toHaveBeenCalledTimes(2)
})

it("leaves that to the shopper after a minute as well", async () => {
  answers({ state: "paid", added: "waiting" })
  await open()
  for (let turn = 0; turn < 30; turn++) await wait()
  expect(check).toHaveBeenCalledTimes(13)
  await act(async () => id("check")!.click())
  expect(check).toHaveBeenCalledTimes(14)
  expect(page().dataset.state).toBe("paid")
})

it("says so when this browser cannot know what was added since", async () => {
  answers({ state: "paid", added: "unknown" })
  await open()
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(/Your order is confirmed\..*If you added something after paying, please add it again\.$/)
  expect(id("check")).toBeNull()
})

it("says so when some of what was added since is not sold any more", async () => {
  settled = { cart: null, unresolved: false }
  answers({ state: "paid", added: "short" })
  await open()
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(/Your order is confirmed\..*Some of what you added since is not available any more\.$/)
  await wait(60_000)
  expect(check).toHaveBeenCalledTimes(1)
})

// The plugin tells only the account that a cart belongs to.
it("asks a customer whose sign-in ran out to sign in, and brings them back to this page", async () => {
  answers("signed-out")
  await open()
  expect(page().textContent).toContain("Sign in to see your order.")
  expect(page().textContent).toContain("please do not pay again")
  expect(page().textContent).not.toMatch(/did not complete|no open payment/)
  expect(links()).toEqual([["Back to the menu", "/us/store"]])
  await act(async () => host.querySelector<HTMLElement>('[data-testid="checkout-sign-in"]')!.click())
  expect(jest.mocked(signInAgain).mock.calls).toEqual([["/us/checkout/return"]])
})

it("keeps asking while the payment is on its way", async () => {
  answers("pending", "pending", "paid")
  await open()
  expect(page().textContent).toContain("please do not pay again")
  expect(id("pay")).toBeNull()
  await wait()
  expect(page().dataset.state).toBe("pending")
  await wait()
  expect(page().dataset.state).toBe("paid")
})

it("stops asking after a minute and leaves it to the shopper", async () => {
  answers("pending")
  await open()
  for (let turn = 0; turn < 30; turn++) await wait()
  expect(check).toHaveBeenCalledTimes(13)
  await act(async () => id("check")!.click())
  expect(check).toHaveBeenCalledTimes(14)
})

it.each([[null], [new TypeError("Failed to fetch")]])("does not know the payment when it cannot ask (%p), and says so", async (answer) => {
  answers(answer)
  await open()
  expect(page().dataset.state).toBe("unavailable")
  expect(page().textContent).toContain("Please do not pay again.")
  expect(page().textContent).not.toMatch(/did not complete|Failed to fetch/)
  expect(clearBagSnapshot).not.toHaveBeenCalled()
})

it.each(["failed", "none"] as const)("offers to pay again only when the backend says %s", async (answer) => {
  answers(answer)
  await open()
  expect(page().textContent).toContain("Your payment did not complete.")
  expect(links()).toEqual([["Pay again", "/us/checkout"], ["Back to your cart", "/us/cart"]])
})

it("has nothing to say about a browser without a cart", async () => {
  answers("gone")
  await open()
  expect(page().textContent).toContain("There is no open payment.")
  expect(links()).toEqual([["Back to the menu", "/us/store"]])
})

it("asks once at a time", async () => {
  let done!: () => void
  check.mockImplementation((_country, onResult) => new Promise((resolve) => { done = () => { onResult({ state: "pending" }); resolve({ state: "pending" }) } }))
  await open()
  await act(async () => done())
  await act(async () => { id("check")!.click(); id("check")!.click() })
  expect(id("check")!.textContent).toBe("Checking…")
  await wait()
  await act(async () => id("check")!.click())
  expect(check).toHaveBeenCalledTimes(2)
})

it("lets the shopper ask again when no answer comes, and still takes one that comes late", async () => {
  const questions: Array<(answer: Answer) => void> = []
  check.mockImplementation((_country, onResult) => { questions.push(onResult); return new Promise<Answer>(() => undefined) })
  await open()
  await wait(14_999)
  expect(page().dataset.state).toBe("checking")
  await wait(1)
  expect(page().dataset.state).toBe("unavailable")
  await act(async () => id("check")!.click())
  expect(questions).toHaveLength(2)
  await act(async () => questions[0]({ state: "paid", added: "short" }))
  expect(page().dataset.state).toBe("paid")
  // By then this browser has let go of the cart, so the second question finds nothing.
  await act(async () => questions[1]({ state: "gone" }))
  expect(page().dataset.state).toBe("paid")
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(/Some of what you added since is not available any more\.$/)
  expect(clearBagSnapshot).toHaveBeenCalledTimes(1)
})
