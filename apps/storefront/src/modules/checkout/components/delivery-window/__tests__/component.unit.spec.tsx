/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import DeliveryWindow from "../index"
import { availabilityKey } from "../logic"
import { selectDeliveryWindow } from "@lib/bag/actions"
import * as data from "@lib/data/delivery"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const refresh = jest.fn()
jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }))
jest.mock("@lib/data/delivery", () => ({ getDeliveryWindows: jest.fn() }))
jest.mock("@lib/bag/actions", () => ({ selectDeliveryWindow: jest.fn() }))
jest.mock(
  "@modules/common/components/localized-client-link",
  () =>
    function MockLink(props: React.ComponentProps<"a">) {
      return React.createElement("a", props)
    },
)
jest.mock("@modules/common/components/ui", () => ({
  Button: function Button(p: React.ComponentProps<"button">) {
    return <button {...p} />
  },
  Heading: function Heading(p: { id?: string; children?: React.ReactNode }) {
    return <h2 id={p.id}>{p.children}</h2>
  },
  Text: function Text(p: { children?: React.ReactNode }) {
    return <p>{p.children}</p>
  },
}))

const getWindows = data.getDeliveryWindows as jest.Mock
const select = selectDeliveryWindow as jest.Mock
const w = (h: number) => ({
  start: `2030-01-01T${h}:00:00Z`,
  end: `2030-01-01T${h + 1}:00:00Z`,
  day: "2030-01-01",
  label: `Window ${h}`,
})
const A = w(10)
const B = w(12)
const avail = (over: Partial<data.DeliveryAvailability> = {}) => ({
  enabled: true,
  windows: [A, B],
  selected: null,
  message: null,
  ...over,
})
const failed = () => ({
  enabled: true,
  windows: [],
  selected: null,
  message: "Delivery windows could not be loaded. Please try again.",
  error: true,
})

let container: HTMLDivElement
let root: Root
const mount = async (a: data.DeliveryAvailability, errors?: Record<string, string>) => {
  await act(async () => {
    root.render(<DeliveryWindow stepNumber={2} cartId="c" hasAddress availability={a} errors={errors} />)
  })
}
const rerender = (a: data.DeliveryAvailability) => mount(a)
const select$ = () => container.querySelector("select") as HTMLSelectElement
const pick = async (value: string) => {
  const el = select$()
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!
    set.call(el, value)
    el.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
const button = (text: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text)) as HTMLButtonElement
const click = (text: string) =>
  act(async () => {
    button(text).click()
  })
const tick = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms)
  })
const deferred = <T,>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  jest.useRealTimers()
})

it("availabilityKey ignores object identity", () => {
  expect(availabilityKey(avail())).toBe(availabilityKey({ ...avail(), windows: [{ ...A }, { ...B }] }))
  expect(availabilityKey(avail())).not.toBe(availabilityKey(avail({ selected: A })))
})

it("a failed background poll keeps the reserved window and recovery panel", async () => {
  await mount(avail({ selected: A, payment_recovery: true }))
  expect(container.textContent).toContain("Recorded window: Window 10")
  getWindows.mockResolvedValue(failed())
  await tick(60_000)
  expect(container.textContent).toContain("Recorded window: Window 10")
  expect(container.textContent).not.toContain("could not be loaded")
})

it("a failed refresh keeps the pick and shows the error", async () => {
  await mount(avail())
  await pick(B.start)
  getWindows.mockResolvedValue(failed())
  await click("Refresh windows")
  expect(select$().value).toBe(B.start)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be loaded")
})

it("a parent re-render with equal content keeps an unsaved pick", async () => {
  await mount(avail())
  await pick(B.start)
  await rerender(avail())
  expect(select$().value).toBe(B.start)
})

it("follows a window that another tab reserved, unless the shopper has picked one here", async () => {
  const reserved = () => (container.querySelector('input[name="delivery_window"]') as HTMLInputElement).value
  await mount(avail({ selected: A }))
  await rerender(avail({ selected: B }))
  expect([select$().value, reserved()]).toEqual([B.start, B.start])
  await pick(A.start)
  await rerender(avail({ selected: { ...B, expires_at: "2030-01-01T09:00:00Z" } }))
  expect([select$().value, reserved()]).toEqual([A.start, ""])
})

it("a changed snapshot keeps the pick while it is still offered", async () => {
  await mount(avail())
  await pick(B.start)
  await rerender(avail({ message: "Updated" }))
  expect(select$().value).toBe(B.start)
  await rerender(avail({ windows: [A] }))
  expect(select$().value).toBe("")
})

it("applies an out-of-order reply only for the newest request", async () => {
  await mount(avail())
  const first = deferred<data.DeliveryAvailability>()
  const second = deferred<data.DeliveryAvailability>()
  getWindows.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await click("Refresh windows") // busy until first resolves
  expect(button("Refresh").disabled).toBe(true)
  // newer poll cannot start while busy; resolve first, then a second refresh
  await act(async () => first.resolve(avail({ windows: [A] })))
  await click("Refresh windows")
  await act(async () => second.resolve(avail({ windows: [B] })))
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", B.start])
})

it("ignores a reply that lands after unmount", async () => {
  const errors = jest.spyOn(console, "error").mockImplementation(() => undefined)
  await mount(avail())
  const d = deferred<data.DeliveryAvailability>()
  getWindows.mockReturnValueOnce(d.promise)
  await click("Refresh windows")
  await act(async () => root.unmount())
  await act(async () => d.resolve(avail({ windows: [A] })))
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
  root = createRoot(container)
})

it("shows a message when selectDeliveryWindow rejects", async () => {
  await mount(avail())
  await pick(A.start)
  select.mockRejectedValue(new Error("boom"))
  await click("Reserve this time")
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Something went wrong")
  expect(button("Reserve").disabled).toBe(false)
})

it("skips the poll while a save runs", async () => {
  await mount(avail())
  await pick(A.start)
  const d = deferred<{ ok: boolean }>()
  select.mockReturnValue(d.promise)
  await click("Reserve this time")
  await tick(60_000)
  expect(getWindows).not.toHaveBeenCalled()
  getWindows.mockResolvedValue(avail({ selected: A }))
  await act(async () => d.resolve({ ok: true }))
  expect(getWindows).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalled()
})

it("a prop change mid-save neither drops the pick nor the save's own reply", async () => {
  await mount(avail())
  await pick(B.start)
  const d = deferred<{ ok: boolean }>()
  select.mockReturnValue(d.promise)
  await click("Reserve this time")
  await rerender(avail({ message: "Server refreshed" })) // older snapshot, no reservation
  getWindows.mockResolvedValue(avail({ selected: B }))
  await act(async () => d.resolve({ ok: true }))
  expect(container.textContent).toContain("Reserved: Window 12")
})

it("a successful poll clears the error left by an earlier failed poll", async () => {
  await mount(avail())
  getWindows.mockResolvedValue(failed())
  await tick(60_000)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be loaded")
  getWindows.mockResolvedValue(avail({ windows: [A] }))
  await tick(60_000)
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", A.start])
})

const fullWindow = "That delivery window is full. Choose another window."
const refreshFullWindow = "That delivery window is full. Select Refresh windows to check again."

it("keeps the suggestion to choose another window when one is available", async () => {
  await mount(avail())
  await pick(A.start)
  select.mockResolvedValue({ ok: false, message: fullWindow })
  getWindows.mockResolvedValue(avail({ windows: [B] }))
  await click("Reserve this time")
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(fullWindow)
  expect(select$().options[1].value).toBe(B.start)
})

it("keeps a refused renewal while the recorded window remains bound, even when only other windows are open", async () => {
  const renewal = { selected: A, payment_recovery: true, payment_renewal: true }
  await mount(avail(renewal))
  select.mockResolvedValue({ ok: false, message: fullWindow })
  getWindows.mockResolvedValue(avail({ ...renewal, windows: [B] }))
  await click("Reserve this time")
  expect(select).toHaveBeenCalledWith(A.start)
  expect(container.querySelector("select")).toBeNull()
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(refreshFullWindow)
  expect(container.textContent).not.toContain("Choose another window")
  expect(button("Refresh windows").disabled).toBe(false)
  await tick(60_000)
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(refreshFullWindow)
  getWindows.mockResolvedValueOnce(failed())
  await click("Refresh windows")
  expect(container.textContent).toContain(refreshFullWindow)
  expect(container.textContent).toContain("Delivery windows could not be loaded.")
  await rerender(avail({ ...renewal, selected: B }))
  expect(container.textContent).not.toContain("That delivery window is full.")
})

it.each([fullWindow, "Payment is being processed for this window."])(
  "clears only a capacity refusal when the recorded window reopens: %s",
  async (message) => {
    const renewal = { selected: A, payment_recovery: true, payment_renewal: true }
    await mount(avail(renewal))
    select.mockResolvedValue({ ok: false, message })
    getWindows.mockResolvedValueOnce(avail({ ...renewal, windows: [B] }))
    await click("Reserve this time")
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    getWindows.mockResolvedValueOnce(avail(renewal))
    await click("Refresh windows")
    expect(select$().value).toBe(A.start)
    expect(button("Reserve this time").disabled).toBe(false)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message === fullWindow ? undefined : message)
  },
)

it("replaces the selection error when the follow-up read finds a payment", async () => {
  await mount(avail())
  await pick(A.start)
  select.mockResolvedValue({ ok: false, message: "Choose another window." })
  getWindows.mockResolvedValue(avail({ selected: B, payment_recovery: true, payment_renewal: true }))
  await click("Reserve this time")
  expect(container.textContent).toContain("Check payment status")
  expect(container.textContent).not.toContain("Choose another window")
})

it("a real race between a poll and a refresh applies only the newest reply", async () => {
  await mount(avail())
  const poll = deferred<data.DeliveryAvailability>()
  const manual = deferred<data.DeliveryAvailability>()
  getWindows.mockReturnValueOnce(poll.promise).mockReturnValueOnce(manual.promise)
  await tick(60_000) // poll in flight, not busy
  await click("Refresh windows") // second concurrent request
  expect(getWindows).toHaveBeenCalledTimes(2)
  await act(async () => manual.resolve(avail({ windows: [B] })))
  await act(async () => poll.resolve(avail({ windows: [A] }))) // older reply lands last
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", B.start])
})

it("an older poll rejection cannot overwrite a successful newer refresh", async () => {
  await mount(avail())
  const poll = deferred<data.DeliveryAvailability>()
  const manual = deferred<data.DeliveryAvailability>()
  getWindows.mockReturnValueOnce(poll.promise).mockReturnValueOnce(manual.promise)
  await tick(60_000)
  await click("Refresh windows")
  expect(getWindows).toHaveBeenCalledTimes(2)
  await act(async () => manual.resolve(avail({ windows: [B] })))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  await act(async () => poll.reject(new Error("Lost connection")))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", B.start])
  expect(button("Refresh").disabled).toBe(false)
})

it("an older poll rejection cannot overwrite a newer reservation refusal", async () => {
  await mount(avail())
  await pick(A.start)
  const poll = deferred<data.DeliveryAvailability>()
  getWindows.mockReturnValueOnce(poll.promise).mockResolvedValueOnce(avail({ windows: [B] }))
  await tick(60_000)
  select.mockResolvedValue({ ok: false, message: "That window is full." })
  await click("Reserve this time")
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("That window is full.")
  await act(async () => poll.reject(new Error("Lost connection")))
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("That window is full.")
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", B.start])
})

it("re-applies a server snapshot equal to the first one after a poll moved the state", async () => {
  await mount(avail())
  getWindows.mockResolvedValue(avail({ windows: [A], message: "Fewer windows" }))
  await tick(60_000)
  expect(container.textContent).toContain("Fewer windows")
  // the server renders the original content again (new object, same content as the first snapshot)
  await rerender(avail())
  expect(container.textContent).not.toContain("Fewer windows")
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", A.start, B.start])
})

it("applies a snapshot that arrived mid-save when no later read supersedes it", async () => {
  await mount(avail())
  await pick(A.start)
  const d = deferred<{ ok: boolean; message?: string }>()
  select.mockReturnValue(d.promise)
  await click("Reserve this time")
  await rerender(avail({ message: "Server note" })) // skipped while busy
  expect(container.textContent).not.toContain("Server note")
  // the save is rejected, so no follow-up read replaces the snapshot
  await act(async () => d.reject(new Error("boom")))
  expect(container.textContent).toContain("Server note")
})

it("asks the server to re-render when a poll recovers from a failed initial read", async () => {
  await mount(failed())
  getWindows.mockResolvedValue(avail({ windows: [A] }))
  await tick(60_000)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(Array.from(select$().options).map((o) => o.value)).toEqual(["", A.start])
  await tick(60_000)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("refreshes the numbered form when a poll finds windows disabled", async () => {
  await mount(avail())
  getWindows.mockResolvedValue(avail({ enabled: false, windows: [] }))
  await tick(60_000)
  expect(refresh).toHaveBeenCalledTimes(1)
  // The server removes step 02 and renumbers the following steps in one update.
  expect(container.querySelector("h2")?.textContent).toBe("02Delivery window")
  await rerender(avail({ enabled: false, windows: [] }))
  expect(container.querySelector("h2")).toBeNull()
  await tick(60_000)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("numbers the window and highlights the panel while a reservation is needed", async () => {
  getWindows.mockResolvedValue(avail())
  await mount(avail())
  expect(container.querySelector("h2")?.textContent).toBe("02Delivery window")
  expect(container.querySelector("section")?.dataset.open).toBe("true")

  getWindows.mockResolvedValue(avail({ selected: A, payment_recovery: true }))
  await rerender(avail({ selected: A, payment_recovery: true }))
  expect(container.querySelector("h2")?.textContent).toBe("02Delivery window")
  expect(container.querySelector("section")?.dataset.open).toBe("false")
})

// The checkout's press reads this field: empty means that a window has to be reserved first.
describe("the field for the press", () => {
  const field = () => container.querySelector<HTMLInputElement>('[name="delivery_window"]')
  const message = () => container.querySelector('[data-testid="field-error"]')?.textContent
  const wrong = { delivery_window: "Reserve a delivery window first." }

  it("is empty until a window is reserved, and says what is missing until then", async () => {
    await mount(avail(), wrong)
    expect(field()!.value).toBe("")
    expect(message()).toBe(wrong.delivery_window)
    await pick(A.start)
    expect(field()!.value).toBe("")
    select.mockResolvedValue({ ok: true })
    getWindows.mockResolvedValue(avail({ selected: A }))
    await click("Reserve this time")
    expect(field()!.value).toBe(A.start)
    expect(message()).toBeUndefined()
  })

  it("holds the reserved window, but not while another one is picked that is not reserved", async () => {
    await mount(avail({ selected: A }), wrong)
    expect(field()!.value).toBe(A.start)
    expect(message()).toBeUndefined()
    await pick(B.start)
    expect(field()!.value).toBe("")
    expect(message()).toBe(wrong.delivery_window)
    await pick("")
    expect(field()!.value).toBe(A.start)
  })

  it.each([
    ["a payment is under way", avail({ selected: A, payment_recovery: true, payment_renewal: true })],
    ["the windows could not be read", failed()],
  ])("is absent when %s, so the backend decides", async (_name, availability) => {
    await mount(availability)
    expect(field()).toBeNull()
  })
})

it("replaces an initial load failure with one refresh alert, then clears it on recovery", async () => {
  await mount(failed())
  getWindows.mockResolvedValue(failed())
  for (let i = 0; i < 2; i++) {
    await click("Refresh windows")
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
  }
  getWindows.mockResolvedValue(avail())
  await click("Refresh windows")
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0)
})
