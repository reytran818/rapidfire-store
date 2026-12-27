/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import EmptyCartMessage from "../index"
import EmptyCartGate from "../gate"
import { useBag } from "@lib/context/bag-context"

// QA walk finding 7: the cart badge counted an item while a slow add was still being saved, and the cart page said
// it was empty. While the bag is saving, or its settled cart holds lines the page has not read yet, the page
// says it is updating and reads the route again once; it falls back to the empty message if that read is still empty.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

jest.mock("@modules/common/components/localized-client-link", () =>
  function Link({ href, children }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
    return <a href={href}>{children}</a>
  },
)

const refresh = jest.fn()
jest.mock("@lib/context/bag-context", () => ({ useBag: jest.fn() }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => refresh }))

const bag = jest.mocked(useBag)
const state = (busy: boolean, items: number) => ({ busy, cart: items ? { id: "cart_1", items: Array.from({ length: items }, (_, i) => ({ id: `l${i}` })) } : null }) as never

function mount() {
  const host = document.createElement("div")
  const root = createRoot(host)
  const render = () => act(() => root.render(<EmptyCartGate><EmptyCartMessage /></EmptyCartGate>))
  return { host, render, unmount: () => act(() => root.unmount()) }
}

beforeEach(() => {
  jest.useFakeTimers()
  refresh.mockReset()
})
afterEach(() => jest.useRealTimers())

it("shows the empty message when nothing is being saved", async () => {
  bag.mockReturnValue(state(false, 0))
  const ui = mount()
  await ui.render()
  expect(ui.host.textContent).toContain("Nothing in your cart yet. Start with a brand you know.")
  expect(ui.host.querySelector('a[href="/store"]')?.textContent).toBe("Browse the menu")
  expect(refresh).not.toHaveBeenCalled()
  ui.unmount()
})

it("says the cart is updating while an add is saved, then reads the route once it lands", async () => {
  bag.mockReturnValue(state(true, 0))
  const ui = mount()
  await ui.render()
  expect(ui.host.textContent).toContain("Updating cart…")
  expect(ui.host.textContent).not.toContain("Nothing in your cart yet. Start with a brand you know.")
  expect(ui.host.querySelector('[role="status"]')).not.toBeNull()
  bag.mockReturnValue(state(false, 1))
  await ui.render()
  expect(refresh).toHaveBeenCalledTimes(1)
  await ui.render()
  expect(refresh).toHaveBeenCalledTimes(1)
  // The route read came back still empty: stop waiting after a while.
  await act(async () => { jest.advanceTimersByTime(10_000) })
  expect(ui.host.textContent).toContain("Nothing in your cart yet. Start with a brand you know.")
  ui.unmount()
})
