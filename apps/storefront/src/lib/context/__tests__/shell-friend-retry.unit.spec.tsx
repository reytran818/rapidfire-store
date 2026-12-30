/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"

// A rate-limited or lost invitation binding is retried from the shell while the receipt cookie is still there
// (the shell answer says so) and the shopper is signed in, within the backend's signup window.
const bindFriend = jest.fn()
jest.mock("@lib/data/friends", () => ({ bindFriend: () => bindFriend() }))
jest.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "us" }),
  usePathname: () => "/us/store",
  useRouter: () => ({ refresh() {} }),
  unstable_rethrow: () => undefined,
}))
jest.mock("@lib/data/cart", () => ({ retrieveSettledCart: async () => null, setBagQuantity: () => new Promise(() => {}) }))

// eslint-disable-next-line import/first
import { ShellProvider } from "@lib/context/shell-context"

const shell = (over: object) => ({ signedIn: false, friendReceipt: false, cart: null, shippingOptions: [], stock: {}, customerHasCart: false, ...over })
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
let root: Root
let host: HTMLDivElement

async function open(answer: object) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, fetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => answer })) })
  document.documentElement.dataset.ageGate = "ok"
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => { root.render(<ShellProvider><p>page</p></ShellProvider>); await flush() })
}

beforeEach(() => { jest.useFakeTimers(); bindFriend.mockReset() })
afterEach(() => { act(() => root.unmount()); host.remove(); jest.useRealTimers() })

it("retries a failed binding after the rate-limit minute and stops once it works", async () => {
  bindFriend.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await open(shell({ signedIn: true, friendReceipt: true }))
  expect(bindFriend).not.toHaveBeenCalled()
  await act(async () => { jest.advanceTimersByTime(5000); await flush() })
  expect(bindFriend).toHaveBeenCalledTimes(1)
  await act(async () => { jest.advanceTimersByTime(61000); await flush() })
  expect(bindFriend).toHaveBeenCalledTimes(2)
  await act(async () => { jest.advanceTimersByTime(300000); await flush() })
  expect(bindFriend).toHaveBeenCalledTimes(2)
})

it("gives up after four attempts", async () => {
  bindFriend.mockResolvedValue(false)
  await open(shell({ signedIn: true, friendReceipt: true }))
  // Each retry is scheduled once the previous answer is in, so step through the waits one by one.
  for (const wait of [5000, 61000, 61000, 61000]) await act(async () => { jest.advanceTimersByTime(wait); await flush() })
  await act(async () => { jest.advanceTimersByTime(600000); await flush() })
  expect(bindFriend).toHaveBeenCalledTimes(4)
})

it.each([["signed out with a receipt", { friendReceipt: true }], ["signed in without a receipt", { signedIn: true }]])(
  "never asks when %s", async (_, answer) => {
    await open(shell(answer))
    await act(async () => { jest.advanceTimersByTime(600000); await flush() })
    expect(bindFriend).not.toHaveBeenCalled()
  })
