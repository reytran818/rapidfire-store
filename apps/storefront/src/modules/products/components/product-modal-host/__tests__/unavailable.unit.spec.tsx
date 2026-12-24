/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import ProductModalHost from ".."
import { loadProduct, peekProduct } from "@lib/data/product-cache"

// QA walk finding 5: a failed product read (timeout, 503) is not a missing product. The sheet says it could not load
// and offers Try again; "This product is not available" is kept for a genuine miss.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

jest.mock("@lib/data/product-cache", () => ({ peekProduct: jest.fn(() => undefined), loadProduct: jest.fn() }))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
let currentHandle = "peach-rings"
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams(`product=${currentHandle}`) }))
jest.mock("@lib/hooks/use-url-overlay", () => ({ PRODUCT_PARAM: "product", useUrlOverlay: () => ({ close: jest.fn() }) }))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }) }))
jest.mock("@modules/common/components/overlay", () => ({
  __esModule: true,
  default: ({ children, "data-testid": testId }: React.PropsWithChildren<{ "data-testid"?: string }>) => <div data-testid={testId}>{children}</div>,
}))
jest.mock("@modules/products/components/product-detail", () => ({
  __esModule: true,
  default: ({ product }: { product: { title: string } }) => <h2 data-testid="product-title">{product.title}</h2>,
}))

const load = jest.mocked(loadProduct)
const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() })
}

async function render() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => root.render(<ProductModalHost />))
  await flush()
  return {
    host,
    rerender: async () => {
      await act(async () => root.render(<ProductModalHost />))
      await flush()
    },
    unmount: () => act(() => root.unmount()),
  }
}
const tryAgain = (host: HTMLElement) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.startsWith("Try"))!

beforeEach(() => {
  load.mockReset()
  jest.mocked(peekProduct).mockClear()
  currentHandle = "peach-rings"
})

it("shows a retry state, not 'not available', when the read fails, and Try again loads it", async () => {
  load.mockRejectedValueOnce(new Error("product 503")).mockResolvedValueOnce({ product: { id: "p", title: "Peach Rings" } as never, stale: false })
  const { host, unmount } = await render()
  expect(host.textContent).toContain("We could not load this product")
  expect(host.textContent).not.toContain("This product is not available")
  const retry = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Try again")!
  expect(retry).toBeTruthy()
  await act(async () => retry.click())
  await flush()
  expect(load).toHaveBeenLastCalledWith("peach-rings", "us", { network: true })
  expect(host.textContent).toContain("Peach Rings")
  unmount()
})

it("keeps 'not available' for a genuine miss", async () => {
  load.mockResolvedValueOnce({ product: null, stale: false })
  const { host, unmount } = await render()
  expect(host.textContent).toContain("This product is not available")
  unmount()
})

// Review qa10-fixes finding 2: one Try again must not put every later product into network-only retry mode.
it("asks normally (cache first, no network flag) for the next product after a Try again", async () => {
  load
    .mockRejectedValueOnce(new Error("product 503"))
    .mockResolvedValueOnce({ product: { id: "p", title: "Peach Rings" } as never, stale: false })
    .mockResolvedValueOnce({ product: { id: "q", title: "Blue Dream" } as never, stale: false })
  const ui = await render()
  await act(async () => tryAgain(ui.host).click())
  await flush()
  expect(load).toHaveBeenLastCalledWith("peach-rings", "us", { network: true })
  jest.mocked(peekProduct).mockClear()
  currentHandle = "blue-dream"
  await ui.rerender()
  expect(peekProduct).toHaveBeenCalledWith("blue-dream")
  expect(load).toHaveBeenLastCalledWith("blue-dream", "us", undefined)
  ui.unmount()
})

// Review qa10-fixes finding 3: Try again keeps keyboard focus.
it("keeps focus on Try again while retrying and when the retry fails again", async () => {
  let fail: (e: Error) => void = () => {}
  load.mockRejectedValueOnce(new Error("product 503")).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }) as never)
  const ui = await render()
  const button = tryAgain(ui.host)
  button.focus()
  await act(async () => button.click())
  await flush()
  // still the failure panel, with the same focused button marked busy
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute("aria-busy")).toBe("true")
  expect(ui.host.textContent).toContain("Trying again")
  await act(async () => fail(new Error("product 503")))
  await flush()
  expect(tryAgain(ui.host)).toBe(button)
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute("aria-busy")).toBeNull()
  ui.unmount()
})

it("moves focus to the product title when a retry succeeds", async () => {
  load.mockRejectedValueOnce(new Error("product 503")).mockResolvedValueOnce({ product: { id: "p", title: "Peach Rings" } as never, stale: false })
  const ui = await render()
  const button = tryAgain(ui.host)
  button.focus()
  await act(async () => button.click())
  await flush()
  expect(document.activeElement?.getAttribute("data-testid")).toBe("product-title")
  ui.unmount()
})

// Review qa10-fixes-fix1 finding 2: a successful Try again left that product on network-only loading for later
// openings (no device-copy fallback). A, B, A: the reopened A asks the normal way again.
it("asks normally again for a product reopened after its Try again succeeded (A, B, A)", async () => {
  load
    .mockRejectedValueOnce(new Error("product 503"))
    .mockResolvedValueOnce({ product: { id: "p", title: "Peach Rings" } as never, stale: false })
    .mockResolvedValueOnce({ product: { id: "q", title: "Blue Dream" } as never, stale: false })
    .mockResolvedValueOnce({ product: { id: "p", title: "Peach Rings" } as never, stale: false })
  const ui = await render()
  await act(async () => tryAgain(ui.host).click())
  await flush()
  expect(load).toHaveBeenLastCalledWith("peach-rings", "us", { network: true })
  currentHandle = ""
  await ui.rerender()
  currentHandle = "blue-dream"
  await ui.rerender()
  jest.mocked(peekProduct).mockClear()
  currentHandle = "peach-rings"
  await ui.rerender()
  expect(peekProduct).toHaveBeenCalledWith("peach-rings")
  expect(load).toHaveBeenLastCalledWith("peach-rings", "us", undefined)
  expect(load).toHaveBeenCalledTimes(4)
  ui.unmount()
})

it("a successful Try again sends no extra read afterwards", async () => {
  load.mockRejectedValueOnce(new Error("product 503")).mockResolvedValue({ product: { id: "p", title: "Peach Rings" } as never, stale: false })
  const ui = await render()
  await act(async () => tryAgain(ui.host).click())
  await flush()
  expect(load).toHaveBeenCalledTimes(2)
  expect(ui.host.textContent).toContain("Peach Rings")
  ui.unmount()
})

it("closing during a retry leaves no busy button, and the reopened product asks normally", async () => {
  load
    .mockRejectedValueOnce(new Error("product 503"))
    .mockImplementationOnce(() => new Promise(() => {}) as never)
    .mockImplementationOnce(() => new Promise(() => {}) as never)
  const ui = await render()
  await act(async () => tryAgain(ui.host).click())
  await flush()
  expect(tryAgain(ui.host).getAttribute("aria-busy")).toBe("true")
  currentHandle = ""
  await ui.rerender()
  currentHandle = "peach-rings"
  await ui.rerender()
  expect(load).toHaveBeenLastCalledWith("peach-rings", "us", undefined)
  // the earlier failure is not shown again while the fresh read runs: the sheet shows its loading state
  expect(ui.host.textContent).not.toContain("We could not load this product")
  expect(ui.host.querySelector('[aria-busy="true"]')).not.toBeNull()
  ui.unmount()
})
