/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import { ReferralCapture } from "@modules/affiliate/referral-capture"
import { getCartStoreCredit, syncCartReferral } from "../actions"
import { captureReferral } from "@lib/data/affiliate"
import type { HttpTypes } from "@medusajs/types"

const search = new URLSearchParams()
jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: jest.fn() }), useSearchParams: () => search }))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => search }))
jest.mock("../actions", () => ({ getCartStoreCredit: jest.fn(), syncCartReferral: jest.fn() }))
jest.mock("@lib/data/affiliate", () => ({ captureReferral: jest.fn() }))
jest.mock("@modules/common/components/ui", () => ({ Button: () => null, Input: () => null }))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: () => null }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  search.delete("ref")
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()) })

it("keeps a failed automatic credit repair hidden without an unhandled transport error", async () => {
  jest.mocked(getCartStoreCredit).mockRejectedValueOnce(new Error("Lost response"))
  await act(async () => root.render(React.createElement(StoreCreditControl, { cart: { id: "cart_test", total: 20 } as HttpTypes.StoreCart })))
  expect(getCartStoreCredit).toHaveBeenCalledWith("cart_test")
  expect(host.textContent).toBe("")
})

it.each([false, true])("contains background referral transport failure, including capture=%s", async (capture) => {
  if (capture) {
    search.set("ref", "TEST")
    jest.mocked(captureReferral).mockRejectedValueOnce(new Error("Lost response"))
  } else jest.mocked(syncCartReferral).mockRejectedValueOnce(new Error("Lost response"))
  await act(async () => root.render(React.createElement(ReferralCapture, { cartId: "cart_test" })))
  expect(capture ? captureReferral : syncCartReferral).toHaveBeenCalledTimes(1)
  expect(sessionStorage.getItem("rf_ref_cart:cart_test:")).toBeNull()
  expect(host.textContent).toBe("")
})
