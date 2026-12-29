/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { CashAppOrderPayment } from ".."
import { getCashAppOrder, reportCashAppPaid } from "../api"

// QA walk finding 8: on the first visit of the confirmation page the Cash App block stayed empty while its first read
// was slow, and a failed first read left it empty with no retry. It now holds its place with a loading line, retries a
// failed read, and renders at once from a server-read view when the page has one.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

jest.mock("../api", () => ({ getCashAppOrder: jest.fn(), reportCashAppPaid: jest.fn() }))
jest.mock("qrcode.react", () => ({ QRCodeSVG: () => <svg /> }))

const get = jest.mocked(getCashAppOrder)
const view = { order_id: "order_1", status: "awaiting_payment", reference: "RF-7K2Q", cashtag: "$ExampleTag", recipient_name: null, amount: "10.00", amount_cents: 1000, currency_code: "usd", pay_url: "https://cash.app/$ExampleTag/10.00", pay_by: null, reported: false } as const

function mount(initial?: typeof view, hasContact = false) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  return {
    host,
    render: (orderId = "order_1") => act(async () => root.render(<CashAppOrderPayment orderId={orderId} initial={initial as never} hasContact={hasContact} />)),
    unmount: () => act(() => root.unmount()),
  }
}

const failure = { ok: false, status: 503, body: null } as const
async function tick(ms = 5_000) {
  await act(async () => { jest.advanceTimersByTime(ms) })
  await act(async () => { await Promise.resolve() })
}

beforeEach(() => {
  jest.useFakeTimers()
  get.mockReset()
})
afterEach(() => jest.useRealTimers())

async function submitReport(host: HTMLElement) {
  const input = host.querySelector("input")!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Example")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

it.each(["paid", "canceled", "reported"] as const)("refreshes immediately on refusal and retires the notice when %s", async (outcome) => {
  const cashapp = outcome === "reported" ? { ...view, reported: true } : { ...view, status: outcome }
  get.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue({ ok: true, status: 200, body: { cashapp } })
  jest.mocked(reportCashAppPaid).mockResolvedValueOnce({ ok: false, status: 400, body: null, message: "Report refused." })
  const ui = mount(view)
  await ui.render()
  await submitReport(ui.host)
  expect(get).toHaveBeenCalledTimes(2)
  expect(ui.host.querySelector("form")).toBeNull()
  expect(ui.host.querySelector('[role="alert"]')).toBeNull()
  await ui.unmount()
})

it("clears a retry notice when a later poll confirms payment", async () => {
  get.mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: view } })
    .mockResolvedValueOnce(failure)
    .mockResolvedValue({ ok: true, status: 200, body: { cashapp: { ...view, status: "paid" } } })
  jest.mocked(reportCashAppPaid).mockResolvedValueOnce(failure)
  const ui = mount(view)
  await ui.render()
  await submitReport(ui.host)
  expect(ui.host.textContent).toContain("Report payment again")
  await tick(60_000)
  expect(ui.host.textContent).not.toContain("Report payment again")
  await ui.unmount()
})

it("holds its place with a loading line while the first read is slow", async () => {
  get.mockReturnValue(new Promise(() => {}))
  const ui = mount()
  await ui.render()
  expect(ui.host.querySelector('[data-testid="cashapp-order-loading"]')?.textContent).toContain("Loading the Cash App payment instructions")
  ui.unmount()
})

it("retries a failed first read and then shows the instructions", async () => {
  get.mockResolvedValueOnce({ ok: false, status: 503, body: null }).mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: view } } as never)
  const ui = mount()
  await ui.render()
  expect(ui.host.textContent).toContain("Payment instructions didn’t load")
  await act(async () => { jest.advanceTimersByTime(5_000) })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(2)
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')).not.toBeNull()
  ui.unmount()
})

it("renders the server-read view at once", async () => {
  get.mockReturnValue(new Promise(() => {}))
  const ui = mount(view)
  await ui.render()
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')?.textContent).toContain("RF-7K2Q")
  ui.unmount()
})

it("renders nothing for an order the backend says has no Cash App payment", async () => {
  get.mockResolvedValue({ ok: false, status: 404, body: null })
  const ui = mount()
  await ui.render()
  expect(ui.host.innerHTML).toBe("")
  ui.unmount()
})

// Review qa10-fixes finding 1: the retry ran once and then stopped while the text said it kept trying.
it("keeps retrying every 5 s: two failures, then the third read shows the instructions", async () => {
  get.mockResolvedValueOnce(failure).mockResolvedValueOnce(failure).mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: view } } as never)
  const ui = mount()
  await ui.render()
  await tick()
  expect(get).toHaveBeenCalledTimes(2)
  expect(ui.host.textContent).toContain("Trying again")
  await tick()
  expect(get).toHaveBeenCalledTimes(3)
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')).not.toBeNull()
  ui.unmount()
})

it("stops after a bounded number of automatic retries, says so, and Try again starts them again", async () => {
  get.mockResolvedValue(failure)
  const ui = mount()
  await ui.render()
  for (let i = 0; i < 20; i += 1) await tick()
  // the first read plus 12 automatic retries (one minute), then no more reads on their own
  expect(get).toHaveBeenCalledTimes(13)
  expect(ui.host.textContent).not.toContain("Trying again")
  expect(ui.host.textContent).toContain("Check your connection")
  const button = Array.from(ui.host.querySelectorAll("button")).find((b) => b.textContent === "Try again")!
  await act(async () => { button.click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(14)
  expect(ui.host.textContent).toContain("Trying again")
  await tick()
  expect(get).toHaveBeenCalledTimes(15)
  ui.unmount()
})

it("stops retrying once unmounted", async () => {
  get.mockResolvedValue(failure)
  const ui = mount()
  await ui.render()
  ui.unmount()
  await tick()
  await tick()
  expect(get).toHaveBeenCalledTimes(1)
})

it("never shows an earlier order's instructions after the order changes", async () => {
  let resolveOld: (v: unknown) => void = () => {}
  get.mockImplementationOnce(() => new Promise((r) => { resolveOld = r }) as never).mockResolvedValueOnce(failure)
  const ui = mount()
  await ui.render("order_1")
  await ui.render("order_2")
  await act(async () => { resolveOld({ ok: true, status: 200, body: { cashapp: view } }) })
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')).toBeNull()
  expect(ui.host.textContent).toContain("Trying again")
  ui.unmount()
})

// Review qa10-fixes-fix1 finding 1: Try again started a second read while one was still loading.
const tryAgainButton = (host: HTMLElement) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Try again")!

it("ignores Try again while an automatic retry is still loading, and marks the button busy", async () => {
  get.mockResolvedValueOnce(failure).mockReturnValueOnce(new Promise(() => {}))
  const ui = mount()
  await ui.render()
  await tick()
  expect(get).toHaveBeenCalledTimes(2)
  const button = tryAgainButton(ui.host)
  expect(button.getAttribute("aria-busy")).toBe("true")
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(button.disabled).toBe(false)
  await act(async () => { button.click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(2)
  ui.unmount()
})

it("sends one read for a double tap of Try again, then lets the next tap through once it answers", async () => {
  let fail: (v: unknown) => void = () => {}
  get.mockResolvedValue(failure)
  const ui = mount()
  await ui.render()
  for (let i = 0; i < 14; i += 1) await tick()
  expect(get).toHaveBeenCalledTimes(13)
  get.mockImplementationOnce(() => new Promise((r) => { fail = r }) as never)
  const button = tryAgainButton(ui.host)
  expect(button.getAttribute("aria-busy")).toBeNull()
  await act(async () => { button.click(); button.click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(14)
  await act(async () => { fail(failure) })
  expect(tryAgainButton(ui.host).getAttribute("aria-busy")).toBeNull()
  await act(async () => { tryAgainButton(ui.host).click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(15)
  ui.unmount()
})

it("a read of an earlier order never clears the in-flight mark of the current order's read", async () => {
  let resolveOld: (v: unknown) => void = () => {}
  get
    .mockImplementationOnce(() => new Promise((r) => { resolveOld = r }) as never)
    .mockResolvedValueOnce(failure)
    .mockReturnValueOnce(new Promise(() => {}))
  const ui = mount()
  await ui.render("order_1")
  await ui.render("order_2")
  // the order change starts its own read at once: the old one does not block it
  expect(get).toHaveBeenCalledTimes(2)
  expect(get.mock.calls.at(-1)?.[0]).toBe("order_2")
  await tick()
  expect(get).toHaveBeenCalledTimes(3)
  await act(async () => { resolveOld(failure) })
  await act(async () => { tryAgainButton(ui.host).click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(3)
  expect(tryAgainButton(ui.host).getAttribute("aria-busy")).toBe("true")
  ui.unmount()
})

// Review qa10-fixes-fix2 finding 1: one read that never settled blocked every later read (Try again, the retry timer
// and the poll). Every read now has a 10 s deadline, after which it is aborted and counts as a failed read.
const hung = () => new Promise(() => {}) as never
const signalOf = (call: number) => get.mock.calls[call]?.[1] as AbortSignal | undefined

it("a read that never settles fails at its 10 s deadline, aborts its request, and the timer starts a new read", async () => {
  get.mockImplementation(hung)
  const ui = mount()
  await ui.render()
  expect(get).toHaveBeenCalledTimes(1)
  expect(signalOf(0)?.aborted).toBe(false)
  await tick(9_999)
  expect(ui.host.textContent).toContain("Loading the Cash App payment instructions")
  await tick(1)
  expect(signalOf(0)?.aborted).toBe(true)
  expect(ui.host.textContent).toContain("Payment instructions didn’t load. Trying again…")
  expect(tryAgainButton(ui.host).getAttribute("aria-busy")).toBeNull()
  await tick()
  expect(get).toHaveBeenCalledTimes(2)
  ui.unmount()
})

it("Try again works after a hung read reaches its deadline", async () => {
  get.mockImplementation(hung)
  const ui = mount()
  await ui.render()
  await tick(10_000)
  get.mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: view } } as never)
  await act(async () => { tryAgainButton(ui.host).click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(2)
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')).not.toBeNull()
  ui.unmount()
})

it("keeps the 12-retry bound and its messages when every read hangs", async () => {
  get.mockImplementation(hung)
  const ui = mount()
  await ui.render()
  for (let i = 0; i < 20; i += 1) await tick(15_000)
  expect(get).toHaveBeenCalledTimes(13)
  expect(ui.host.textContent).toContain("Payment instructions didn’t load. Check your connection.")
  await act(async () => { tryAgainButton(ui.host).click() })
  await act(async () => { await Promise.resolve() })
  expect(get).toHaveBeenCalledTimes(14)
  expect(ui.host.textContent).toContain("Trying again")
  ui.unmount()
})

it("the poll carries on after a poll read hangs", async () => {
  get.mockImplementationOnce(hung).mockImplementation(hung)
  const ui = mount(view)
  await ui.render()
  // the first read hangs and fails at 10 s; the shown view stays and the next poll tick reads again
  await tick(10_000)
  await tick(50_000)
  expect(get).toHaveBeenCalledTimes(2)
  // that poll read hangs too: its deadline frees the next tick
  await tick(10_000)
  await tick(50_000)
  expect(get).toHaveBeenCalledTimes(3)
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')?.textContent).toContain("RF-7K2Q")
  ui.unmount()
})

it("an order change during a hung read aborts it, never publishes it, and the new order reads at once", async () => {
  let resolveOld: (v: unknown) => void = () => {}
  get.mockImplementationOnce(() => new Promise((r) => { resolveOld = r }) as never).mockImplementation(hung)
  const ui = mount()
  await ui.render("order_1")
  await ui.render("order_2")
  expect(signalOf(0)?.aborted).toBe(true)
  expect(signalOf(1)?.aborted).toBe(false)
  expect(get.mock.calls[1]?.[0]).toBe("order_2")
  await act(async () => { resolveOld({ ok: true, status: 200, body: { cashapp: view } }) })
  expect(ui.host.querySelector('[data-testid="cashapp-order-payment"]')).toBeNull()
  // the old read's abort did not mark the new order's read as failed
  expect(ui.host.textContent).toContain("Loading the Cash App payment instructions")
  await tick(10_000)
  expect(signalOf(1)?.aborted).toBe(true)
  expect(ui.host.textContent).toContain("Trying again")
  ui.unmount()
})

it("unmounting aborts a hung read and nothing more is read", async () => {
  get.mockImplementation(hung)
  const ui = mount()
  await ui.render()
  ui.unmount()
  expect(signalOf(0)?.aborted).toBe(true)
  await tick(30_000)
  expect(get).toHaveBeenCalledTimes(1)
})

it.each([true, false])("keeps the receipt and reference after cancellation, contact configured: %s", async (hasContact) => {
  for (const reference of [view.reference, null]) {
    get.mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: { ...view, reference, status: "canceled" } } })
    const ui = mount(undefined, hasContact)
    await ui.render()
    const text = ui.host.textContent!
    expect(text).toContain("Already paid? Keep your receipt")
    expect(text.includes("Get help")).toBe(hasContact)
    expect(text.includes("Include your payment reference")).toBe(hasContact && !!reference)
    expect(text.includes("Your reference is RF-7K2Q")).toBe(!!reference)
    ui.unmount()
  }
})

it("replaces payment instructions with a warning when a payment is reported", async () => {
  get.mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: view } })
  const ui = mount()
  await ui.render()
  const status = () => ui.host.querySelector('[data-testid="cashapp-status"]')?.textContent
  expect(status()).toBe("Waiting for payment")
  expect(ui.host.textContent).toContain("Open Cash App")
  expect(ui.host.textContent).toContain("Report payment")
  expect(ui.host.querySelector('[data-testid="cashapp-copy-reference"]')?.getAttribute("aria-label")).toBe("Copy note")

  get.mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: { ...view, reported: true } } })
  await tick(60_000)
  expect(status()).toBe("Checking your payment")
  expect(ui.host.textContent).toContain("Don’t send another payment.")
  expect(ui.host.textContent).not.toMatch(/Open Cash App|Report payment|Already paid|send the exact amount|Payment confirmed/)
  expect(ui.host.querySelector('[data-testid="cashapp-instructions"]')).toBeNull()
  ui.unmount()
})

it("stops showing where to pay once the time is over, also while the order cannot be read", async () => {
  get.mockResolvedValueOnce({ ok: true, status: 200, body: { cashapp: { ...view, pay_in_ms: 90_000 } } } as never).mockResolvedValue(failure)
  const ui = mount()
  await ui.render()
  await tick(80_000)
  expect(ui.host.textContent).toContain("ExampleTag")
  await tick(15_000)
  expect(ui.host.textContent).not.toContain("ExampleTag")
  expect(ui.host.querySelector('[data-testid="cashapp-open-link"]')).toBeNull()
  expect(ui.host.querySelector('[data-testid="cashapp-expired"]')?.textContent).toContain("Don’t send a payment now.")
  // Somebody who paid in time can still say so.
  expect(ui.host.querySelector("form")).not.toBeNull()
  // Staff gave more time: the next good answer shows the instructions again.
  get.mockResolvedValue({ ok: true, status: 200, body: { cashapp: { ...view, pay_in_ms: 600_000 } } } as never)
  for (let s = 0; s < 60; s += 5) await tick()
  expect(ui.host.textContent).toContain("ExampleTag")
  await ui.unmount()
})
