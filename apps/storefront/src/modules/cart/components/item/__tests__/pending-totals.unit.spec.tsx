/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import Item from ".."
import { CartUpdatingProvider, CartUpdatingRegion } from "@modules/cart/components/cart-updating"
import { updateLineItem } from "@lib/bag/actions"

// QA walk finding 2 (cart page): while a quantity change is saved, the select keeps the quantity the shopper chose and
// the server totals are marked "Updating cart" until the server cart for that change has arrived. A refusal goes back to
// the server quantity at once.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const refresh = jest.fn()
let stock: number | undefined
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ stockOf: () => stock, lines: [] }) }))
jest.mock("@lib/bag/actions", () => ({ updateLineItem: jest.fn() }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => refresh }))
jest.mock("@modules/deals/components/remove-bundle-button", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/common/components/delete-button", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/products/components/thumbnail", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: ({ children }: React.PropsWithChildren) => <a>{children}</a>,
}))
jest.mock("@modules/common/components/line-item-price", () => ({
  __esModule: true,
  default: ({ item }: { item: { quantity: number } }) => <span data-testid="line-total">{item.quantity * 70}</span>,
}))
jest.mock("@modules/common/components/line-item-unit-price", () => ({ __esModule: true, default: () => null }))

const update = jest.mocked(updateLineItem)
const line = (quantity: number) => ({ id: "item_1", quantity, product_title: "Product", variant_id: "size", variant: { title: "14 g", manage_inventory: true } }) as never

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function mount() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  const render = (quantity: number) =>
    act(() =>
      root.render(
        <CartUpdatingProvider>
          <table><tbody><Item item={line(quantity)} currencyCode="usd" /></tbody></table>
          <CartUpdatingRegion><span data-testid="subtotal">{quantity * 70}</span></CartUpdatingRegion>
        </CartUpdatingProvider>
      )
    )
  const select = () => host.querySelector("select") as HTMLSelectElement
  const busy = () => host.querySelector('[data-testid="cart-updating-region"]')!.getAttribute("aria-busy") === "true"
  const status = () => host.querySelector('[data-testid="cart-updating-status"]')!.textContent
  const choose = (value: string) =>
    act(async () => {
      select().value = value
      select().dispatchEvent(new Event("change", { bubbles: true }))
    })
  return { host, render, select, busy, status, choose, unmount: () => act(() => root.unmount()) }
}

beforeEach(() => {
  update.mockReset()
  refresh.mockReset()
})

it("keeps the chosen quantity and marks totals updating until the server cart for the change arrives", async () => {
  const save = deferred<{ ok: true }>()
  update.mockReturnValue(save.promise as never)
  const ui = mount()
  await ui.render(1)
  await ui.choose("2")
  expect(ui.select().value).toBe("2")
  expect(ui.busy()).toBe(true)
  expect(ui.status()).toBe("Updating cart")
  // The save answers but the page still holds the old server cart: still updating, and the route is asked again.
  await act(async () => save.resolve({ ok: true }))
  expect(ui.busy()).toBe(true)
  expect(ui.select().value).toBe("2")
  expect(refresh).toHaveBeenCalledTimes(1)
  // The server cart for the change arrives.
  await ui.render(2)
  expect(ui.busy()).toBe(false)
  expect(ui.status()).toBe("")
  expect(ui.select().value).toBe("2")
  ui.unmount()
})

it("does not refresh when the new server cart came with the save", async () => {
  const save = deferred<{ ok: true }>()
  update.mockReturnValue(save.promise as never)
  const ui = mount()
  await ui.render(1)
  await ui.choose("3")
  await ui.render(3)
  await act(async () => save.resolve({ ok: true }))
  expect(ui.busy()).toBe(false)
  expect(refresh).not.toHaveBeenCalled()
  ui.unmount()
})

it("goes back to the server quantity at once on a refusal", async () => {
  update.mockResolvedValue({ ok: false, message: "Not allowed" } as never)
  const ui = mount()
  await ui.render(1)
  await ui.choose("2")
  expect(ui.select().value).toBe("1")
  expect(ui.busy()).toBe(false)
  expect(ui.host.textContent).toContain("Not allowed")
  ui.unmount()
})

it("names the size, caps options by available units and retains a pending value on stock loss", async () => {
  const save = deferred<{ ok: false; message: string }>()
  update.mockReturnValue(save.promise as never)
  const ui = mount()
  stock = 5
  await ui.render(2)
  expect(ui.select().getAttribute("aria-label")).toContain("14 g")
  expect(Array.from(ui.select().options, (option) => option.value).filter(Boolean)).toEqual(["1", "2", "3", "4", "5"])
  await ui.choose("5")
  stock = 0
  await ui.render(2)
  expect(ui.select().value).toBe("5")
  expect(ui.select().options).toHaveLength(2)
  await act(async () => save.resolve({ ok: false, message: "Retry" }))
  expect(ui.select().value).toBe("2")
  stock = undefined
  await ui.render(2)
  expect(ui.select().options).toHaveLength(11)
  ui.unmount()
})
