/** @jest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import DeferredOverlays from ".."

jest.mock("@lib/performance/overlay-loaders", () => Object.fromEntries([
  "overlayShell", "searchPanel", "deliveryPanel", "bagOverlay", "productOverlay", "menuPanel", "filterSheet", "toastRegion", "shippingNudge",
  "firstVisitPreload",
].map((name) => [name, { load: jest.fn().mockResolvedValue({ runFirstVisitPreload: () => () => {} }), warm: jest.fn() }])))
jest.mock("next/dynamic", () => () => () => null)
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }), useRouter: () => ({}) }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ cart: null, isOpen: false }) }))
jest.mock("@lib/context/shell-context", () => ({ useShell: () => ({ shippingOptions: [] }) }))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@lib/hooks/use-ask-shell-for-options", () => ({ useAskShellForOptions: () => {} }))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => new URLSearchParams() }))

const parts = jest.requireMock<Record<string, { load: jest.Mock }>>("@lib/performance/overlay-loaders")
const loaded = () => Object.keys(parts).filter((name) => parts[name].load.mock.calls.length)

// An iPhone opens its keyboard only for a field that is there before the tap is over, so the code of the two overlays that are typed
// in must not come late. Safari has no idle callback: there the shop loads one group per second.
test("loads what is typed in together with the overlay shell, and everything else after it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  const root = createRoot(document.createElement("div"))
  act(() => root.render(<DeferredOverlays />))
  expect(loaded()).toEqual([])
  await act(() => jest.advanceTimersByTimeAsync(1500))
  expect(loaded()).toEqual(["overlayShell", "searchPanel", "deliveryPanel"])
  await act(() => jest.advanceTimersByTimeAsync(6000))
  expect(loaded()).toEqual(Object.keys(parts).filter((name) => name !== "shippingNudge"))
  act(() => root.unmount())
  jest.useRealTimers()
})

test("a page with product tiles warms the sheet in the first idle slot after confirmation", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  jest.clearAllMocks()
  const card = document.createElement("article")
  card.className = "rf-catalog-card"
  document.body.append(card)
  const root = createRoot(document.createElement("div"))
  try {
    act(() => root.render(<DeferredOverlays />))
    expect(loaded()).toEqual([])
    await act(() => jest.advanceTimersByTimeAsync(1500))
    expect(loaded()).toContain("productOverlay")
    await act(() => jest.advanceTimersByTimeAsync(6000))
    expect(parts.productOverlay.load).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    card.remove()
    jest.useRealTimers()
  }
})
