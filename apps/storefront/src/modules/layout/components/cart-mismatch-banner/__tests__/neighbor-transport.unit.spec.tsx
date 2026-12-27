/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import { redirect } from "next/navigation"
import AccountNav from "@modules/account/components/account-nav"
import { signout } from "@lib/data/customer"
import ConfirmPanel from "@modules/email/confirm-panel"
import UnsubscribePanel from "@modules/email/unsubscribe-panel"
import StockAlertConfirmPanel from "@modules/email/stock-alert-confirm-panel"
import TransferActions from "@modules/order/components/transfer-actions"
import RemoveBundleButton from "@modules/deals/components/remove-bundle-button"
import BackInStockButton from "@modules/products/components/back-in-stock"
import ReviewForm from "@modules/reviews/review-form"
import ReportButton from "@modules/reviews/report-button"
import { submitConfirmSubscription, submitUnsubscribe } from "@lib/data/email-preferences"
import { requestBackInStock, submitStockAlertConfirm } from "@lib/data/stock-alerts"
import { acceptTransferRequest, declineTransferRequest } from "@lib/data/orders"
import { removeBundleFromBag } from "@lib/bag/bundles"
import { getReviewEligibility, reportReview } from "@lib/data/review-actions"

jest.mock("next/navigation", () => ({ ...jest.requireActual("next/navigation"), useParams: () => ({ countryCode: "us" }), usePathname: () => "/us/account" }))
jest.mock("@medusajs/icons", () => ({ ArrowRightOnRectangle: () => null }))
jest.mock("@lib/data/customer", () => ({ signout: jest.fn() }))
jest.mock("@lib/bag/snapshot", () => ({ clearBagSnapshot: jest.fn() }))
jest.mock("@lib/context/shell-failure", () => ({ clearShellHints: jest.fn() }))
jest.mock("@modules/common/components/ui", () => ({
  Button: ({ isLoading, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { isLoading?: boolean; variant?: string; size?: string }) => <button {...props} disabled={isLoading || props.disabled} />,
  Text: (props: React.ComponentProps<"p">) => <p {...props} />,
  clx: (...values: unknown[]) => values.filter(v => typeof v === "string").join(" "),
}))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }))
jest.mock("@lib/data/email-preferences", () => ({ submitConfirmSubscription: jest.fn(), submitUnsubscribe: jest.fn() }))
jest.mock("@lib/data/stock-alerts", () => ({ submitStockAlertConfirm: jest.fn(), requestBackInStock: jest.fn() }))
jest.mock("@lib/data/orders", () => ({ acceptTransferRequest: jest.fn(), declineTransferRequest: jest.fn() }))
jest.mock("@lib/bag/bundles", () => ({ removeBundleFromBag: jest.fn() }))
jest.mock("@lib/data/review-actions", () => ({ reportReview: jest.fn(), getReviewEligibility: jest.fn() }))
const show = jest.fn()
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({ show }) }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => jest.fn() }))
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
const click = async (button: Element) => {
  const key = Object.keys(button).find(k => k.startsWith("__reactProps"))!
  await act(async () => { await (button as unknown as Record<string, { onClick: () => Promise<void> }>)[key].onClick() })
}
it.each([
  ["email confirmation", () => <ConfirmPanel token="test" />, submitConfirmSubscription],
  ["unsubscribe", () => <UnsubscribePanel token="test" email="test@example.com" alreadyUnsubscribed={false} />, submitUnsubscribe],
  ["stock confirmation", () => <StockAlertConfirmPanel token="test" />, submitStockAlertConfirm],
] as const)("contains rejected %s requests and allows retry", async (_name, render, action) => {
  jest.mocked(action).mockRejectedValue(new Error("private transport details"))
  act(() => root.render(render()))
  const button = host.querySelector("button")!
  await click(button)
  expect(button.disabled).toBe(false)
  expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy()
  expect(host.textContent).not.toContain("private transport details")
  await click(button)
  expect(action).toHaveBeenCalledTimes(2)
})
it.each([
  ["Accept transfer", acceptTransferRequest], ["Decline transfer", declineTransferRequest],
] as const)("contains a rejected %s and re-enables both buttons", async (label, action) => {
  jest.mocked(action).mockRejectedValue(new Error("private transport details"))
  act(() => root.render(<TransferActions id="test-order" token="test" />))
  await click(Array.from(host.querySelectorAll("button")).find(button => button.textContent === label)!)
  expect(Array.from(host.querySelectorAll("button")).every(button => !button.disabled)).toBe(true)
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We could not update that transfer. Please try again.")
})
it("contains rejected bundle removal, releases pending and uses a fixed error toast", async () => {
  jest.mocked(removeBundleFromBag).mockRejectedValue(new Error("private details"))
  act(() => root.render(<RemoveBundleButton instanceId="test" title="Test bundle" />))
  await click(host.querySelector("button")!)
  expect(host.querySelector("button")!.disabled).toBe(false)
  expect(show).toHaveBeenCalledWith({ message: "We could not remove that bundle. Please try again.", tone: "error" })
})
it("contains a rejected stock-alert request and releases pending", async () => {
  jest.mocked(requestBackInStock).mockRejectedValue(new Error("private details"))
  act(() => root.render(<BackInStockButton variantId="test" sizeLabel="Test size" />))
  await click(host.querySelector("button")!)
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We couldn’t confirm your alert. Refresh to check this size again.")
  expect(host.textContent).not.toContain("Saving")
})
it("contains a rejected review report without losing the retry form", async () => {
  jest.mocked(reportReview).mockRejectedValue(new Error("private details"))
  act(() => root.render(<ReportButton reviewId="test" />))
  await click(host.querySelector("button")!)
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We could not send that report. Please try again.")
  expect(host.querySelector('button[type="submit"]')?.hasAttribute("disabled")).toBe(false)
})

it("contains rejected logout requests and releases pending", async () => {
  jest.mocked(signout).mockRejectedValue(new Error("private details"))
  act(() => root.render(<AccountNav customer={null} />))
  await click(host.querySelector('[data-testid="logout-button"]')!)
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We could not sign you out. Please try again.")
  expect(Array.from(host.querySelectorAll('[data-testid="logout-button"]')).every(button => !(button as HTMLButtonElement).disabled)).toBe(true)
})
it("preserves the real logout redirect control flow", async () => {
  let navigation: unknown
  try { redirect("/us/account") } catch (error) { navigation = error }
  jest.mocked(signout).mockRejectedValue(navigation)
  act(() => root.render(<AccountNav customer={null} />))
  await expect(click(host.querySelector('[data-testid="logout-button"]')!)).rejects.toBe(navigation)
})

it("reports an eligibility read failure without claiming the shopper did not buy the product", async () => {
  jest.mocked(getReviewEligibility).mockRejectedValue(new Error("private details"))
  await act(async () => { root.render(<ReviewForm productId="test" productName="Test product" />) })
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We couldn’t check if you can review this product. Refresh this page.")
  expect(host.textContent).not.toContain("Only customers")
})

it("asks shoppers to refresh when availability is uncertain", async () => {
  jest.mocked(requestBackInStock).mockResolvedValueOnce({ outcome: "in_stock" })
  act(() => root.render(<BackInStockButton variantId="test" sizeLabel="Test size" />))
  await click(host.querySelector("button")!)
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Refresh to check availability.")
})

it("prevents another guest stock confirmation while its request is pending", async () => {
  jest.mocked(requestBackInStock).mockResolvedValueOnce({ outcome: "need_email" })
  act(() => root.render(<BackInStockButton variantId="test" sizeLabel="Test size" />))
  await click(host.querySelector("button")!)
  let resolve!: (value: Awaited<ReturnType<typeof requestBackInStock>>) => void
  jest.mocked(requestBackInStock).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!
  act(() => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
  expect(!host.contains(submit) || submit.disabled).toBe(true)
  await act(async () => { resolve({ outcome: "confirmation_sent" }) })
  expect(host.querySelector('[role="status"]')?.textContent).toBe("If you receive a link, open it and select Confirm.")
  expect(host.textContent).not.toContain("Saving...")
})
