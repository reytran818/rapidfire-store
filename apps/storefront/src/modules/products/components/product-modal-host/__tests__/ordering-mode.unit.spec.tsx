/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import ProductModalHost from ".."

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

jest.mock("@lib/data/product-cache", () => ({
  peekProduct: () => ({ id: "product", title: "Product" }),
  loadProduct: jest.fn(),
}))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@lib/hooks/use-url-search", () => ({
  useStaticSearchParams: () => new URLSearchParams("product=product"),
}))
jest.mock("@lib/hooks/use-url-overlay", () => ({
  PRODUCT_PARAM: "product",
  useUrlOverlay: () => ({ close: jest.fn() }),
}))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }) }))
jest.mock("@modules/common/components/overlay", () => ({
  __esModule: true,
  default: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}))
jest.mock("@modules/products/components/product-detail", () => ({
  __esModule: true,
  default: ({ orderingDisabled = false }: { orderingDisabled?: boolean }) => (
    <button disabled={orderingDisabled}>Add to cart</button>
  ),
}))

const originalDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE
afterEach(() => {
  if (originalDemoMode === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = originalDemoMode
})

it.each([
  ["true", true],
  ["false", false],
  [undefined, false],
  ["1", false],
] as const)("product sheet host uses demo flag %s as disabled=%s", (flag, disabled) => {
  if (flag === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = flag
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    act(() => root.render(<ProductModalHost />))
    expect(host.querySelector("button")?.disabled).toBe(disabled)
  } finally {
    act(() => root.unmount())
  }
})
