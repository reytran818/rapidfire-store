/** @jest-environment jsdom */
import React, { act, lazy, Suspense } from "react"
import { hydrateRoot, type Root } from "react-dom/client"

// The server sends every page complete, and the page wakes up part by part as its scripts arrive. When an ordinary context
// changes above a part that is still asleep, React throws that part away and shows its placeholder until the script is there:
// on a slow phone the whole page went blank right after it had appeared. This runs the real shell (shell state, toasts, cart)
// around a part whose script has not arrived. What is awake must have the news at once, and the rest must stay as it is.
const mockRouter = { refresh() {} }
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => "/us/store",
  useRouter: () => mockRouter,
  unstable_rethrow: () => undefined,
}))
jest.mock("@lib/data/cart", () => ({ retrieveSettledCart: async () => null, setBagQuantity: () => new Promise(() => {}) }))

// eslint-disable-next-line import/first
import { writeBagSnapshot } from "@lib/bag/snapshot"
// eslint-disable-next-line import/first
import { useBag } from "@lib/context/bag-context"
// eslint-disable-next-line import/first
import { ShellBag } from "@lib/context/shell-bag"
// eslint-disable-next-line import/first
import { ShellProvider, useShell } from "@lib/context/shell-context"
// eslint-disable-next-line import/first
import { ToastProvider, useToast, useToastState } from "@lib/context/toast-context"

const cart = {
  id: "cart_a", currency_code: "usd", total: 40, updated_at: "2026-12-25T12:00:00Z", customer_id: null,
  items: [{ id: "line_a", variant_id: "variant_a", product_id: "prod_a", title: "1 unit", product_title: "Cherry", unit_price: 20, quantity: 2 }],
}
const rails = { buyAgain: { items: [{ id: "prod_a" }] }, forYou: null }
const shellOf = (over: object) => ({ signedIn: false, cart: null, shippingOptions: [], stock: {}, customerHasCart: true, ...over })
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

let shell: ReturnType<typeof useShell>
let bag: ReturnType<typeof useBag>
let toast: ReturnType<typeof useToast>
let messages: string[]
/** The header: awake from the start, it shows the count and the messages. */
function Header() {
  shell = useShell()
  bag = useBag()
  toast = useToast()
  messages = useToastState().toasts.map((t) => t.message)
  return null
}
/** The product list, with how many are in the cart. */
function Cherry() {
  const { liveCount } = useBag()
  return <ul><li>Cherry</li><li>{liveCount ?? 0}</li></ul>
}

let host: HTMLDivElement
let root: Root
let arrive: () => void
let complaints: jest.SpyInstance
beforeEach(() => {
  complaints = jest.spyOn(console, "error")
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  document.documentElement.dataset.ageGate = "ok"
  host = document.body.appendChild(document.createElement("div"))
})
afterEach(() => {
  expect(complaints).not.toHaveBeenCalled() // React says there when the page does not fit what the server sent
  complaints.mockRestore()
  act(() => root.unmount())
  host.remove()
  jest.useRealTimers()
})

let list: Element | null
/** The server's own list, not one that was drawn again. */
const kept = () => { expect(host.querySelector("ul")).toBe(list); expect(host.textContent).not.toContain("Loading") }

/** Opens the page as the server sent it. The script of its product list is still on the way. */
async function open(answers: Record<string, unknown>) {
  Object.assign(globalThis, { fetch: jest.fn(async (url: string) => { const answer = answers[url.split("?")[0]]; return (Array.isArray(answer) ? answer.shift() : answer) ?? reply(404, null) }) })
  host.innerHTML = '<main><!--$--><ul><li>Cherry</li><li>0</li></ul><!--/$--></main>'
  list = host.querySelector("ul")
  const List = lazy(() => new Promise<{ default: typeof Cherry }>((resolve) => { arrive = () => resolve({ default: Cherry }) }))
  await act(async () => {
    root = hydrateRoot(host, (
      <ShellProvider>
        <ToastProvider>
          <ShellBag orderMinimum={0} upsellFeatured={[]} upsellCheap={[]}>
            <Header />
            <main><Suspense fallback={<p>Loading</p>}><List /></Suspense></main>
          </ShellBag>
        </ToastProvider>
      </ShellProvider>
    ))
    await flush()
  })
}

it.each([
  ["a new customer", { "/api/shell": reply(200, shellOf({})) }, false, 0],
  ["a customer with a cart", { "/api/shell": reply(200, shellOf({ cart, stock: { variant_a: 9 } })) }, true, 2],
  ["a signed-in customer", { "/api/shell": reply(200, shellOf({ cart, signedIn: true })), "/api/shell/rails": reply(200, rails) }, true, 2],
])("keeps the page of %s while its script is on the way, and has the answer at once", async (_, answers, copy, count) => {
  if (copy) writeBagSnapshot(cart as never)
  await open(answers)
  kept()
  expect([shell.ready, bag.liveCount, shell.railsReady]).toEqual([true, count, true])
  await act(async () => { window.dispatchEvent(new Event("focus")); await flush() })
  kept()

  await act(async () => { arrive(); await flush() })
  kept()
  expect(list!.textContent).toBe(`Cherry${count}`)
})

it.each([["before", new Promise(() => {}), 1], ["after", reply(200, shellOf({ cart })), 3]])("keeps the page when something is added %s the answer is there", async (_, answer, number) => {
  await open({ "/api/shell": answer })
  await act(async () => { void bag.add("variant_a", 1); await flush() })
  kept()
  expect(bag.quantityOf("variant_a")).toBe(number)
})

it("keeps the page when a message shows", async () => {
  await open({ "/api/shell": reply(200, shellOf({})) })
  act(() => { toast.show({ message: "Hello" }) })
  kept()
  expect(messages).toEqual(["Hello"])
})

it("keeps the page when the shell does not answer, and when it answers later", async () => {
  jest.useFakeTimers()
  document.cookie = "rf_bag=1"
  await open({ "/api/shell": [reply(503, null), reply(200, shellOf({ cart }))] })
  kept()
  expect(shell.ready).toBe(false)
  await act(async () => { await jest.advanceTimersByTimeAsync(3500) })
  kept()
  expect([shell.ready, bag.liveCount]).toEqual([true, 2])
})
