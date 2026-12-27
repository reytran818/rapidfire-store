/** @jest-environment jsdom */
import React, { act } from "react"
import type { HttpTypes } from "@medusajs/types"
import { createRoot, Root } from "react-dom/client"
import CartMismatchBanner from ".."
import DeleteButton from "@modules/common/components/delete-button"
import EditAddress from "@modules/account/components/address-card/edit-address-modal"
import { transferCart, deleteLineItem } from "@lib/bag/actions"
import { deleteCustomerAddress } from "@lib/data/customer"

jest.mock("@medusajs/icons", () => ({
  ExclamationCircleSolid: () => null, Trash: () => null, PencilSquare: () => null,
  Spinner: () => <span className="animate-spin" />,
}))
jest.mock("@modules/common/components/ui", () => ({
  Button: ({ isLoading, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { isLoading?: boolean; variant?: string; size?: string }) => <button disabled={isLoading || props.disabled} {...props} />,
  Heading: ({ children, ...props }: React.ComponentProps<"h2">) => <h2 {...props}>{children}</h2>,
  Text: ({ children, ...props }: React.ComponentProps<"p">) => <p {...props}>{children}</p>,
  clx: (...values: unknown[]) => values.filter(v => typeof v === "string").join(" "),
}))
jest.mock("@lib/bag/actions", () => ({ transferCart: jest.fn(), deleteLineItem: jest.fn() }))
jest.mock("@lib/data/customer", () => ({ deleteCustomerAddress: jest.fn(), updateCustomerAddress: jest.fn() }))
jest.mock("@modules/common/components/modal", () => {
  const Modal = () => null
  return { __esModule: true, default: Object.assign(Modal, { Body: Modal, Footer: Modal, Title: Modal }) }
})
jest.mock("@modules/checkout/components/country-select", () => () => null)
jest.mock("@modules/checkout/components/submit-button", () => ({ SubmitButton: () => null }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.clearAllMocks()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

// Invoke the actual rendered handler so a rejected request is observed by the test.
const click = async (button: Element) => {
  const key = Object.keys(button).find(k => k.startsWith("__reactProps"))!
  await act(async () => { await (button as unknown as Record<string, { onClick: () => Promise<void> }>)[key].onClick() })
}

it("contains a rejected cart transfer, clears pending, and allows a successful retry", async () => {
  jest.mocked(transferCart).mockRejectedValueOnce(new Error("private transport details"))
  act(() => root.render(<CartMismatchBanner />))
  const button = host.querySelector("button")!
  await click(button)
  expect(button.disabled).toBe(false)
  expect(button.textContent).toBe("Try again")
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We still couldn’t link your cart. Check your connection and try again.")
  jest.mocked(transferCart).mockResolvedValueOnce(undefined)
  await click(button)
  expect(button.disabled).toBe(false)
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("")
})

it("shows a returned item deletion failure with the danger token and clears pending", async () => {
  jest.mocked(deleteLineItem).mockResolvedValue({ ok: false, message: "Item could not be removed." })
  act(() => root.render(<DeleteButton id="line-test" />))
  await click(host.querySelector("button")!)
  const alert = host.querySelector('[role="alert"]')!
  expect(alert.textContent).toBe("Item could not be removed.")
  expect(alert.classList.contains("text-danger")).toBe(true)
  expect(host.querySelector(".animate-spin")).toBeNull()
})

it.each(["refusal", "transport"])("contains address deletion %s and renders an accessible error token", async kind => {
  if (kind === "transport") jest.mocked(deleteCustomerAddress).mockRejectedValue(new Error("private transport details"))
  else jest.mocked(deleteCustomerAddress).mockResolvedValue({ ok: false, message: "Address could not be removed." })
  act(() => root.render(<EditAddress region={{} as HttpTypes.StoreRegion} address={{ id: "address-test" } as HttpTypes.StoreCustomerAddress} />))
  const button = host.querySelector('[data-testid="address-delete-button"]')!
  await click(button)
  const alert = host.querySelector('[role="alert"]')!
  expect(alert.textContent).toBe(kind === "transport" ? "We could not remove that address. Please try again." : "Address could not be removed.")
  expect(alert.classList.contains("text-danger")).toBe(true)
  expect((button as HTMLButtonElement).disabled).toBe(false)
})

it("keeps transfer pending until settlement and resets after a returned refusal", async () => {
  let resolve!: (value: Awaited<ReturnType<typeof transferCart>>) => void
  jest.mocked(transferCart).mockReturnValue(new Promise(done => { resolve = done }))
  act(() => root.render(<CartMismatchBanner />))
  const button = host.querySelector("button")!
  let request!: Promise<void>
  const key = Object.keys(button).find(k => k.startsWith("__reactProps"))!
  act(() => { request = (button as unknown as Record<string, { onClick: () => Promise<void> }>)[key].onClick() })
  expect(button.disabled).toBe(true)
  await act(async () => { resolve({ ok: false, message: "Please retry the transfer." }); await request })
  expect(button.disabled).toBe(false)
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Please retry the transfer.")
})

it.each(["success", "transport"])("clears item deletion pending on %s", async kind => {
  if (kind === "transport") jest.mocked(deleteLineItem).mockRejectedValue(new Error("private details"))
  else jest.mocked(deleteLineItem).mockResolvedValue({ ok: true, data: undefined })
  act(() => root.render(<DeleteButton id="line-test" />))
  await click(host.querySelector("button")!)
  expect(host.querySelector("button")!.disabled).toBe(false)
  expect(host.querySelector(".animate-spin")).toBeNull()
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(kind === "transport" ? "We could not remove that item. Please try again." : "")
})
