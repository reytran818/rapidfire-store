/** @jest-environment jsdom */
import { readFileSync } from "node:fs"
import postcss from "postcss"
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import DealBuilder from "../deal-builder"
import { dealProductDetails } from "../deal-product-details"
import { addBundleToBag } from "@lib/bag/bundles"
import {
  getDealBuilder,
  quoteBundle,
  type BuilderProduct,
  type BundleAddResult,
  type BundleQuote,
  type DealView,
} from "@lib/data/deals"
jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/revalidation/route-refresh", () => ({
  useRouteRefresh: () => jest.fn(),
}))
const mockOpenOverlay = jest.fn()
jest.mock("@lib/hooks/use-url-overlay", () => ({
  BAG_PARAM: "bag",
  useUrlOverlay: () => ({ open: mockOpenOverlay }),
}))
const mockShow = jest.fn()
jest.mock("@lib/context/toast-context", () => ({
  useToast: () => ({ show: mockShow }),
}))
jest.mock("@lib/bag/bundles", () => ({ addBundleToBag: jest.fn() }))
jest.mock("@lib/data/deals", () => ({
  getDealBuilder: jest.fn(),
  quoteBundle: jest.fn(),
}))
jest.mock("@modules/design", () => ({
  ActionButton: ({
    isLoading: _loading,
    fullWidth: _full,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    isLoading?: boolean
    fullWidth?: boolean
  }) => <button {...props} />,
}))
jest.mock("@modules/common/components/ui", () => ({
  clx: (...args: unknown[]) => args.filter(Boolean).join(" "),
}))
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const deal: DealView = {
  id: "test",
  title: "Test bundle",
  description: null,
  category_handles: [],
  default_variation_index: 0,
  max_per_strain: 1,
  sort_order: 0,
  variations: [
    {
      index: 0,
      label: "Test size",
      unit_label: "unit",
      total_units: 1,
      denomination_per_unit: 1,
      category_handle: null,
      fixed_price_cents: null,
    },
  ],
}
const quote = {
  ok: true,
  complete: true,
  picked: 1,
  total_units: 1,
  total_cents: 100,
  list_cents: 100,
  savings_cents: 0,
} as const

const product = {
  product_id: "test",
  handle: "test",
  title: "Test product",
  thumbnail: null,
  brands: [],
  category_handle: "test",
  variant_id: "test",
  max_units: 1,
  unit_cents: 100,
  original_cents: null,
}

const builderSlots = {
  heading: null, skeleton: null, categoryNote: null, unavailable: null,
  sortOptions: null, nextIcon: null, receiptIcon: null, boltIcon: null,
}
const brandLabels = { brandNames: {}, brands: [] }
const withDetails = (product: BuilderProduct) => ({
  ...product,
  details: dealProductDetails(product, "unit", {}),
})

it("applies the bundle action colors only when the completion button is enabled", () => {
  const css = postcss.parse(readFileSync("src/styles/original/catalog.css", "utf8"))
  const decision = document.createElement("div")
  decision.className = "rf-deal-decision"
  const action = decision.appendChild(document.createElement("button"))
  action.dataset.testid = "deal-add"

  const matchingActionColors = () => {
    const utilities: string[] = []
    css.walkRules((rule) => {
      if (!rule.selector.includes('[data-testid="deal-add"]')) return
      if (!action.matches(rule.selector)) return
      rule.walkAtRules("apply", ({ params }) => {
        utilities.push(...params.split(/\s+/).filter((name) =>
          ["bg-action", "bg-action-hover", "bg-action-pressed", "text-action-fg"].includes(name),
        ))
      })
    })
    return utilities
  }

  expect(matchingActionColors()).toEqual(expect.arrayContaining(["bg-action", "text-action-fg"]))
  action.disabled = true
  expect(matchingActionColors()).toEqual([])
})

it("lets the product list grow to its last row before the sticky receipt", () => {
  const css = postcss.parse(readFileSync("src/styles/original/catalog.css", "utf8"))
  const page = document.createElement("div")
  page.className = "rf-deals-v2"
  const products = page.appendChild(document.createElement("ul"))
  products.dataset.testid = "deal-products"
  products.className = "rf-deal-v2-products"
  let limit: string | undefined
  css.walkRules((rule) => {
    if (!/deal-(?:v2-)?products/.test(rule.selector) || !products.matches(rule.selector)) return
    rule.walkDecls("max-block-size", (declaration) => {
      limit = declaration.value
    })
  })
  expect(limit).toBe("none")
})

it("shows every bundle size in a named selector and changes selection without inventing a popular size", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const labels = ["3 units", "7 units with a longer label", "10 units"]
  const multiSizeDeal = {
    ...deal,
    default_variation_index: 1,
    variations: labels.map((label, index) => ({ ...deal.variations[0], index, label })),
  }
  jest.mocked(getDealBuilder).mockResolvedValue({
    ...brandLabels,
    deal: multiSizeDeal,
    variation_index: 1,
    products: [],
  })
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={multiSizeDeal} slots={builderSlots} />))
    const group = host.querySelector('[role="group"][aria-label="Bundle size"]')!
    const chips = Array.from(group.querySelectorAll<HTMLButtonElement>("button"))
    expect(chips.map((chip) => chip.textContent)).toEqual(labels)
    expect(chips.map((chip) => chip.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"])
    await act(async () => chips[2].click())
    expect(chips.map((chip) => chip.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"])
    expect(getDealBuilder).toHaveBeenLastCalledWith(deal.id, 2)
  } finally {
    act(() => root.unmount())
  }
})

it("stays on screen while the pictures and texts of its rows arrive, and asks for them once", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const arriving = deferred<{ default: () => React.ReactNode }>()
  const Details = React.lazy(() => arriving.promise)
  jest.mocked(getDealBuilder).mockReset().mockResolvedValue({
    ...brandLabels,
    deal,
    variation_index: 0,
    products: [{ ...product, details: <Details /> }],
  })
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(
      <React.StrictMode>
        <React.Suspense fallback="The card's own placeholder">
          <DealBuilder countryCode="us" deal={deal} slots={builderSlots} />
        </React.Suspense>
      </React.StrictMode>
    ))
    expect(host.textContent).not.toContain("The card's own placeholder")
    expect(host.querySelector('[data-testid="deal-product"]')).not.toBeNull()
    const asked = jest.mocked(getDealBuilder).mock.calls.length
    await act(async () => arriving.resolve({ default: () => "Picture and text" }))
    expect(host.querySelector('[data-testid="deal-product"]')!.textContent).toContain("Picture and text")
    // In development React repeats the effects of a part that was hidden and comes back: the builder then asked again,
    // was hidden again by the new answer, and so on.
    expect(getDealBuilder).toHaveBeenCalledTimes(asked)
  } finally {
    act(() => root.unmount())
  }
})

it.each([
  "success",
  "failure",
  "older success after failure",
  "older failure after success",
])("discards an obsolete quote: %s", async (kind) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  const old = deferred<BundleQuote>()
  const next = deferred<BundleQuote>()
  jest.mocked(getDealBuilder).mockResolvedValue({
    ...brandLabels,
    deal,
    variation_index: 0,
    products: [withDetails(product)],
  })
  jest
    .mocked(quoteBundle)
    .mockReset()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(next.promise)
  const host = document.createElement("div")
  const root = createRoot(host)
  const click = (label: string) =>
    act(() => {
      host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()
    })
  try {
    await act(async () => {
      root.render(<DealBuilder countryCode="us" deal={deal} slots={builderSlots} />)
    })
    click("Increase quantity of Test product")
    click("Decrease quantity of Test product")
    if (kind.startsWith("older")) {
      click("Increase quantity of Test product")
      await act(async () => {
        if (kind.includes("after failure")) next.reject(new Error("new"))
        else next.resolve(quote)
      })
    }
    await act(async () => {
      if (kind === "success" || kind.includes("older success"))
        old.resolve(quote)
      else old.reject(new Error("old"))
    })
    expect(!!host.querySelector('[data-testid="deal-error"]')).toBe(
      kind.includes("after failure"),
    )
    const total = host.querySelector('[data-testid="deal-total"]')
    expect(!!total).toBe(kind.includes("after success"))

    // The product choices come before the single decision group in reading order.
    const products = host.querySelector('[data-testid="deal-products"]')!
    const progress = host.querySelector('[data-testid="deal-progress"]')!
    const price = host.querySelector('[data-testid="deal-price"]')!
    const action = host.querySelector('[data-testid="deal-add"]')!
    expect(products.compareDocumentPosition(progress)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(progress.compareDocumentPosition(price)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(price.compareDocumentPosition(action)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(host.querySelectorAll('[data-testid="deal-add"]')).toHaveLength(1)
  } finally {
    act(() => root.unmount())
  }
})

it("renders money only in the receipt for the current complete pick", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  const twoUnitDeal = {
    ...deal,
    variations: [{ ...deal.variations[0], total_units: 2, fixed_price_cents: 599 }],
  }
  const reply = deferred<BundleQuote>()
  jest.mocked(getDealBuilder).mockResolvedValue({
    ...brandLabels,
    deal: twoUnitDeal,
    variation_index: 0,
    products: [
      { ...product, unit_cents: 299, original_cents: 399 },
      { ...product, product_id: "other", title: "Other product", unit_cents: 499 },
    ].map(withDetails),
  })
  jest.mocked(quoteBundle).mockReset().mockReturnValueOnce(reply.promise)
  const host = document.createElement("div")
  const root = createRoot(host)
  const click = (label: string) =>
    act(() => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
  const expectNoMoney = () => expect(host.textContent).not.toMatch(/\$\s*\d/)
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={twoUnitDeal} slots={builderSlots} />))
    const rows = Array.from(host.querySelectorAll('[data-testid="deal-product"]'))
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.textContent).toContain("Priced in bundle")
    expect(quoteBundle).not.toHaveBeenCalled()
    expectNoMoney()

    click("Increase quantity of Test product")
    expect(quoteBundle).not.toHaveBeenCalled()
    expectNoMoney()

    click("Increase quantity of Other product")
    expect(quoteBundle).toHaveBeenCalledTimes(1)
    expectNoMoney()

    await act(async () => reply.resolve({ ...quote, picked: 2, total_units: 2, total_cents: 600, list_cents: 798, savings_cents: 198 }))
    expect(host.textContent?.match(/\$\d+\.\d{2}/g)).toEqual(["$7.98", "$6.00", "$1.98", "$6.00"])
    for (const row of rows) expect(row.textContent).not.toMatch(/\$\s*\d/)

    click("Decrease quantity of Other product")
    expectNoMoney()
  } finally {
    act(() => root.unmount())
  }
})

it("retries a refused quote for the same picks and displays only returned amounts", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  jest.mocked(getDealBuilder).mockResolvedValue({
    ...brandLabels,
    deal,
    variation_index: 0,
    products: [withDetails({
      product_id: "retry-product",
      handle: "retry-product",
      title: "Retry product",
      thumbnail: null,
      brands: [],
      category_handle: "test",
      variant_id: "retry-product",
      max_units: 1,
      unit_cents: 250,
      original_cents: 500,
    })],
  })
  const retry = deferred<BundleQuote>()
  jest.mocked(quoteBundle).mockReset()
    .mockResolvedValueOnce({ ok: false, message: "The selected item is no longer available." })
    .mockReturnValueOnce(retry.promise)
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={deal} slots={builderSlots} />))
    const add = host.querySelector<HTMLButtonElement>('[data-testid="deal-add"]')!
    expect(host.querySelector('[data-testid="deal-total"]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Increase quantity of Retry product"]')!.click())
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The selected item is no longer available.")
    expect(add.disabled).toBe(true)
    const retryButton = host.querySelector<HTMLButtonElement>('[data-testid="deal-quote-retry"]')!
    await act(async () => retryButton.click())
    expect(quoteBundle).toHaveBeenCalledTimes(2)
    expect(jest.mocked(quoteBundle).mock.calls[1]).toEqual(jest.mocked(quoteBundle).mock.calls[0])
    expect(host.querySelector('[data-testid="deal-total"]')).toBeNull()
    expect(add.disabled).toBe(true)
    await act(async () => retry.resolve({ ...quote, list_cents: 250, savings_cents: 150 }))
    expect(host.querySelector('[data-testid="deal-price"]')?.textContent).toContain("Items separately$2.50")
    expect(host.querySelector('[data-testid="deal-total"]')?.textContent).toBe("$1.00")
    expect(host.querySelector('[data-testid="deal-savings"]')?.textContent).toBe("$1.50")
    expect(add.disabled).toBe(false)
  } finally {
    act(() => root.unmount())
  }
})

it("opens the existing cart overlay only after the server confirms the bundle add", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  mockOpenOverlay.mockClear()
  const pendingAdd = deferred<BundleAddResult>()
  jest.mocked(addBundleToBag).mockReturnValueOnce(pendingAdd.promise)
  jest.mocked(getDealBuilder).mockResolvedValue({ ...brandLabels, deal, variation_index: 0, products: [withDetails(product)] })
  jest.mocked(quoteBundle).mockReset().mockResolvedValue(quote)
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={deal} slots={builderSlots} />))
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Increase quantity of Test product"]')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="deal-add"]')!.click())
    expect(mockOpenOverlay).not.toHaveBeenCalled()
    await act(async () => pendingAdd.resolve({ ok: true, title: deal.title, total_cents: 100, savings_cents: 0 }))
    expect(mockOpenOverlay).toHaveBeenCalledTimes(1)
    expect(mockOpenOverlay).toHaveBeenCalledWith("bag", "1")
    const receipt = host.querySelector('[data-rf-accent="receipt"][data-added]')
    expect(receipt).not.toBeNull()
    expect(receipt?.getAttribute("data-rf-arcade")).toBe("1")
  } finally {
    act(() => root.unmount())
  }
})

it("uses the shared magenta stepper with clearly disabled bounds in the owner's screenshot state", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  const fourUnitDeal = { ...deal, variations: [{ ...deal.variations[0], total_units: 4 }] }
  const item = (product_id: string, title: string, max_units: number) =>
    withDetails({ ...product, product_id, handle: product_id, variant_id: product_id, title, max_units })
  jest.mocked(getDealBuilder).mockResolvedValue({
    ...brandLabels,
    deal: fourUnitDeal,
    variation_index: 0,
    products: [item("a", "Picked product", 3), item("b", "Untouched product", 3), item("c", "Limited product", 1)],
  })
  jest.mocked(quoteBundle).mockReset().mockResolvedValue({ ...quote, complete: false, picked: 2, total_units: 4 })
  const host = document.createElement("div")
  const root = createRoot(host)
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={fourUnitDeal} slots={builderSlots} />))
    await act(async () => button("Increase quantity of Picked product").click())
    await act(async () => button("Increase quantity of Limited product").click())
    const groups = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="deal-product"] [role="group"]'))
    expect(groups).toHaveLength(3)
    for (const group of groups) {
      // The shared stepper (magenta action treatment), not a Deals-only fork.
      expect(group.className).toContain("bg-action")
      expect(group.className).toContain("text-action-fg")
      expect(group.className).toContain("rf-stepper-bounded")
      expect(group.querySelector('[data-testid="stepper-decrease"]')).not.toBeNull()
    }
    expect(button("Decrease quantity of Untouched product").disabled).toBe(true)
    expect(button("Maximum quantity of Limited product reached").disabled).toBe(true)
    expect(button("Decrease quantity of Limited product").disabled).toBe(false)
    expect(button("Decrease quantity of Picked product").disabled).toBe(false)
    expect(button("Increase quantity of Picked product").disabled).toBe(false)
    // Never the cart's remove button at one.
    expect(host.querySelector('[aria-label="Remove Limited product from cart"]')).toBeNull()
  } finally {
    act(() => root.unmount())
  }
})

it("keeps no Deals-only stepper styling in the catalog stylesheet", () => {
  const css = postcss.parse(readFileSync("src/styles/original/catalog.css", "utf8"))
  const offenders: string[] = []
  css.walkRules((rule) => {
    if (!rule.selector.includes("rf-deal-v2-stepper")) return
    offenders.push(rule.selector)
  })
  expect(offenders).toEqual([])
})

it("keeps keyboard focus on the other quantity button when the pressed one disables", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  const twoUnitDeal = { ...deal, variations: [{ ...deal.variations[0], total_units: 2 }] }
  jest.mocked(getDealBuilder).mockResolvedValue({
    ...brandLabels,
    deal: twoUnitDeal,
    variation_index: 0,
    products: [withDetails({ ...product, title: "Focus product", max_units: 1 })],
  })
  jest.mocked(quoteBundle).mockReset().mockResolvedValue({ ...quote, complete: false, picked: 1, total_units: 2 })
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={twoUnitDeal} slots={builderSlots} />))
    const plus = host.querySelector<HTMLButtonElement>('[aria-label="Increase quantity of Focus product"]')!
    plus.focus()
    await act(async () => plus.click())
    await frame()
    expect(plus.disabled).toBe(true)
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Decrease quantity of Focus product")
    const minus = document.activeElement as HTMLButtonElement
    await act(async () => minus.click())
    await frame()
    expect(minus.disabled).toBe(true)
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Increase quantity of Focus product")
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

// The cart that was there before was paid at Main Store, and this is the only place that says so. Also when the deal itself is refused then.
it.each([
  [{ ok: true, total_cents: 100, savings_cents: 0, title: "Test bundle", notice: "Your earlier cart is paid and ordered." }, ["Your earlier cart is paid and ordered.", "Test bundle added to your cart"]],
  [{ ok: false, message: "Pick 4 units.", notice: "Your earlier cart is paid and ordered." }, ["Your earlier cart is paid and ordered."]],
  [{ ok: true, total_cents: 100, savings_cents: 0, title: "Test bundle" }, ["Test bundle added to your cart"]],
] as Array<[BundleAddResult, string[]]>)("tells what happened to the cart before, beside the answer to the deal (%#)", async (answer, told) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  mockShow.mockClear()
  jest.mocked(getDealBuilder).mockResolvedValue({ ...brandLabels, deal, variation_index: 0, products: [withDetails(product)] })
  jest.mocked(quoteBundle).mockReset().mockResolvedValue(quote)
  jest.mocked(addBundleToBag).mockReset().mockResolvedValue(answer)
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DealBuilder countryCode="us" deal={deal} slots={builderSlots} />))
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Increase quantity of Test product"]')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="deal-add"]')!.click())
    expect(mockShow.mock.calls.map(([toast]) => toast.message)).toEqual(told)

    // Also to somebody who went on to another page before the answer was there.
    if (!answer.notice) return
    await act(async () => root.render(null))
    await act(async () => root.render(<DealBuilder countryCode="us" deal={deal} slots={builderSlots} />))
    if (answer.ok) await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Increase quantity of Test product"]')!.click())
    const late = deferred<BundleAddResult>()
    jest.mocked(addBundleToBag).mockReturnValueOnce(late.promise)
    mockShow.mockClear()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="deal-add"]')!.click())
    await act(async () => root.render(null))
    await act(async () => late.resolve(answer))
    expect(mockShow.mock.calls.map(([toast]) => toast.message)).toEqual([answer.notice])
  } finally {
    act(() => root.unmount())
  }
})
