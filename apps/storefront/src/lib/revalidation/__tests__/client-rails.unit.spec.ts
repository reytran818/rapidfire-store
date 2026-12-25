jest.mock("react", () => ({ ...jest.requireActual("react"), useSyncExternalStore: jest.fn(), useContext: jest.fn(), useLayoutEffect: jest.fn(), useEffect: jest.fn(), useState: jest.fn(), useRef: jest.fn(), useTransition: jest.fn(), useMemo: jest.fn((fn) => fn()), useCallback: jest.fn((fn) => fn) }))
jest.mock("@lib/context/live-context", () => jest.requireActual("@lib/context/__tests__/plain-context"))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@modules/personal/rec-section", () => ({ __esModule: true, default: () => null }))
jest.mock("@lib/data/recommendations", () => ({
  getForYou: jest.fn(), getRecentlyViewedCards: jest.fn(), getAlsoBought: jest.fn(),
  readRecentlyViewed: jest.fn(() => ["prod_example"]), onRecentlyViewedChange: jest.fn(),
}))
import { useLayoutEffect, useSyncExternalStore, useContext, useEffect, useState, useRef, useTransition, useMemo, useCallback } from "react"
import { getAlsoBought, getForYou, getRecentlyViewedCards, readRecentlyViewed, onRecentlyViewedChange, type RecommendationCard } from "@lib/data/recommendations"
import { useAlsoBought } from "@lib/hooks/use-also-bought"
jest.mock("next/navigation", () => ({ useRouter: jest.fn(), useParams: () => ({ countryCode: "us" }), useSearchParams: () => new URLSearchParams() }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ count: 0 }) }))
jest.mock("@lib/data/cart", () => ({ setBagQuantity: jest.fn() }))
jest.mock("@lib/bag/queue", () => ({
  CartWriteCancelled: class extends Error {},
  setBagQuantity: jest.fn(),
  cartSettlement: {
    subscribe: jest.fn(),
    getSnapshot: () => ({ revision: 0, active: 0, unresolved: false, cart: undefined }),
    getServerSnapshot: () => ({ revision: 0, active: 0, unresolved: false, cart: undefined }),
    refresh: jest.fn(), reconcile: jest.fn(), reset: jest.fn(),
  },
}))
jest.mock("@lib/hooks/use-url-overlay", () => ({ useUrlOverlay: () => ({}) }))
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({}) }))
jest.mock("@lib/bag/snapshot", () => ({ readBagSnapshot: () => null, writeBagSnapshot: jest.fn(), clearBagSnapshot: jest.fn() }))
jest.mock("@lib/tracking/use-add-tracking", () => ({ useAddTracking: () => jest.fn() }))
const { BagProvider } = jest.requireActual("@lib/context/bag-context")
import { useRouter } from "next/navigation"
import { holdRouteRefresh, routeRefreshPending, useRouteRefresh } from "../route-refresh"
import PwaRegister from "@modules/pwa/pwa-register"
import ForYouSection from "@modules/personal/for-you-section"
import RecentlyViewedSection from "@modules/personal/recently-viewed-content"

const card = (price: number): RecommendationCard => ({
  id: "prod_example", handle: "example", title: "Example", thumbnail: null, brand: null,
  strain_type: null, tier: null, category: null, from_price: price, currency_code: "usd", in_stock: true, unit: null,
})
const flush = async () => {
  jest.advanceTimersByTime(100)
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

// Preserve state and honor effect dependencies across renders, like router.refresh().
// Rerendering with unchanged inputs must not run a mount effect again.
function mounted(render: () => RecommendationCard[]) {
  const states: unknown[] = []
  const effects: { effect: () => void | (() => void); deps: readonly unknown[] | undefined; cleanup?: () => void }[] = []
  const refs: { current: unknown }[] = []
  let refIndex = 0
  let stateIndex = 0
  let effectIndex = 0
  const install = () => {
    jest.mocked(useRef).mockImplementation((initial: unknown) => {
      const index = refIndex++
      refs[index] ??= { current: initial }
      return refs[index] as never
    })
    jest.mocked(useState).mockImplementation((initial?: unknown) => {
      const index = stateIndex++
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial
      return [states[index], (value: unknown) => { states[index] = typeof value === "function" ? value(states[index]) : value }] as never
    })
    const effectHook: typeof useEffect = (effect, deps) => {
      const index = effectIndex++
      const previous = effects[index]
      if (previous && deps && previous.deps?.length === deps.length && deps.every((d, i) => Object.is(d, previous.deps![i]))) return
      previous?.cleanup?.()
      const cleanup = effect()
      effects[index] = { effect, deps, cleanup: typeof cleanup === "function" ? cleanup : undefined }
    }
    jest.mocked(useLayoutEffect).mockImplementation(effectHook)
    jest.mocked(useEffect).mockImplementation(effectHook)
  }
  return {
    render: () => {
      install()
      refIndex = 0
      stateIndex = 0
      effectIndex = 0
      return render()
    },
    replayEffects: () => {
      effects.forEach((e) => e.cleanup?.())
      effects.forEach((e) => { const result = e.effect(); e.cleanup = typeof result === "function" ? result : undefined })
    },
    unmount: () => effects.forEach((e) => e.cleanup?.()),
  }
}

const originalWindow = global.window
const originalDocument = global.document
const tab = (visibilityState = "visible") => ({
  window: Object.assign(new EventTarget(), { setTimeout, clearTimeout, location: { pathname: "/us", search: "?sw=1" } }), document: Object.assign(new EventTarget(), { visibilityState }),
})
beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(global, tab())
  jest.resetAllMocks()
  jest.mocked(useSyncExternalStore).mockImplementation((_subscribe, getSnapshot) => getSnapshot())
  jest.mocked(useMemo).mockImplementation((fn) => fn())
  jest.mocked(useCallback).mockImplementation((fn) => fn)
  jest.mocked(readRecentlyViewed).mockReturnValue(["prod_example"])
  jest.mocked(onRecentlyViewedChange).mockReturnValue(() => undefined)
  jest.mocked(useContext).mockReturnValue("request-one:0")
})

afterEach(() => {
  jest.useRealTimers()
  Object.assign(global, { window: originalWindow, document: originalDocument })
})

describe.each(["recently-viewed", "anonymous-for-you", "client-also-bought"])("mounted %s", (rail) => {
  const request = () => rail === "recently-viewed" ? getRecentlyViewedCards : rail === "anonymous-for-you" ? getForYou : getAlsoBought
  const respond = (cards: RecommendationCard[]) => {
    if (rail === "recently-viewed") jest.mocked(getRecentlyViewedCards).mockResolvedValueOnce(cards)
    else if (rail === "client-also-bought") jest.mocked(getAlsoBought).mockResolvedValueOnce(cards)
    else jest.mocked(getForYou).mockResolvedValueOnce({ items: cards, personalized: true, based_on: { purchases: false, viewed: true } })
  }
  const mount = () => mounted(() => rail === "recently-viewed" ? RecentlyViewedSection({}).props.cards
    : rail === "anonymous-for-you" ? ForYouSection({}).props.cards : useAlsoBought("prod_example"))

  it.each(["route-refresh", "focus", "sell-out", "lookup-failure", "restock"])("refetches after %s with unchanged product and browsing ids", async (trigger) => {
    const warm = trigger === "restock" ? [] : [card(40)]
    respond(warm)
    const view = mount()
    view.render()
    await flush()
    expect(view.render()).toEqual(warm)
    expect(request()).toHaveBeenCalledTimes(1)
    const fresh = trigger === "sell-out" || trigger === "lookup-failure" ? [] : [card(27)]
    respond(fresh)
    jest.mocked(useContext).mockReturnValue(trigger === "focus" ? "request-one:1" : "request-two:0")
    view.render()
    await flush()
    expect(view.render()).toEqual(fresh)
    expect(request()).toHaveBeenCalledTimes(2)
    view.unmount()
  })
})


describe.each(["recently-viewed", "anonymous-for-you", "client-also-bought"])("several tabs with %s", (rail) => {
  it("keeps hidden tabs dirty and coalesces browsing, focus, visibility and reconciliation on return", async () => {
    const notifications: (() => void)[] = []
    jest.mocked(onRecentlyViewedChange).mockImplementation((callback) => {
      notifications.push(callback)
      return () => undefined
    })
    jest.mocked(getForYou).mockResolvedValue({ items: [card(27)], personalized: true, based_on: { purchases: false, viewed: true } })
    jest.mocked(getRecentlyViewedCards).mockResolvedValue([card(27)])
    jest.mocked(getAlsoBought).mockResolvedValue([card(27)])
    const request = rail === "recently-viewed" ? getRecentlyViewedCards : rail === "anonymous-for-you" ? getForYou : getAlsoBought
    const tabs = [tab(), tab("hidden"), tab("hidden")].map((environment) => {
      Object.assign(global, environment)
      const view = mounted(() => rail === "recently-viewed" ? RecentlyViewedSection({}).props.cards
        : rail === "anonymous-for-you" ? ForYouSection({}).props.cards : useAlsoBought("prod_example"))
      view.render()
      return { ...environment, view }
    })
    await flush()
    expect(request).toHaveBeenCalledTimes(1)
    jest.mocked(readRecentlyViewed).mockReturnValue(["prod_current", "prod_example"])
    for (const notify of notifications) { notify(); notify() }
    for (const environment of tabs) {
      Object.assign(global, environment)
      jest.mocked(useContext).mockReturnValue("request-two:0")
      environment.view.render()
    }
    await flush()
    expect(request).toHaveBeenCalledTimes(2)
    for (const environment of tabs.slice(1)) {
      Object.assign(global, environment)
      environment.document.visibilityState = "visible"
      environment.document.dispatchEvent(new Event("visibilitychange"))
      environment.window.dispatchEvent(new Event("focus"))
      jest.mocked(useContext).mockReturnValue("request-three:1")
      environment.view.render()
      const before = jest.mocked(request).mock.calls.length
      await flush()
      expect(request).toHaveBeenCalledTimes(before + 1)
      expect(environment.view.render()).toEqual([card(27)])
      if (rail === "recently-viewed") expect(getRecentlyViewedCards).toHaveBeenLastCalledWith(["prod_current", "prod_example"])
      if (rail === "anonymous-for-you") expect(getForYou).toHaveBeenLastCalledWith({ viewed: ["prod_current", "prod_example"], limit: 12 })
    }
    for (const environment of tabs) environment.view.unmount()
  })
})


it("waits for service-worker route reconciliation and performs one request per personal rail", async () => {
  jest.mocked(getRecentlyViewedCards).mockResolvedValue([card(40)])
  const view = mounted(() => RecentlyViewedSection({}).props.cards)
  view.render()
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  const route = (pending: boolean) => window.dispatchEvent(Object.assign(new Event("rf-route-refresh"), { detail: pending }))
  route(true)
  document.dispatchEvent(new Event("visibilitychange"))
  window.dispatchEvent(new Event("focus"))
  jest.mocked(useContext).mockReturnValue("request-one:2")
  view.render()
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  jest.mocked(getRecentlyViewedCards).mockResolvedValue([card(27)])
  jest.mocked(useContext).mockReturnValue("request-two:2")
  view.render()
  route(false)
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(2)
  expect(view.render()).toEqual([card(27)])
  view.unmount()
  window.dispatchEvent(new Event("focus"))
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(2)
})

it("keeps one request in flight and never publishes a superseded price", async () => {
  let finish: (cards: RecommendationCard[]) => void = () => undefined
  jest.mocked(getRecentlyViewedCards).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  jest.mocked(getRecentlyViewedCards).mockResolvedValueOnce([card(27)])
  const view = mounted(() => RecentlyViewedSection({}).props.cards)
  view.render()
  await flush()
  for (let i = 0; i < 3; i++) {
    jest.mocked(useContext).mockReturnValue(`request-${i}:0`)
    view.render()
    window.dispatchEvent(new Event("focus"))
  }
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  finish([card(40)])
  await flush()
  expect(view.render()).toEqual([])
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(2)
  expect(view.render()).toEqual([card(27)])
  view.unmount()
})


it("queues matching service-worker messages in a hidden tab and refreshes once on return", async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(global, "navigator")
  const worker = Object.assign(new EventTarget(), { register: jest.fn().mockResolvedValue({}), controller: null,
    ready: Promise.resolve({}) })
  Object.defineProperty(global, "navigator", { configurable: true, value: { serviceWorker: worker } })
  const environment = tab("hidden")
  Object.assign(environment.document, { readyState: "complete", activeElement: null, querySelectorAll: () => [] })
  Object.assign(global, environment)
  const refresh = jest.fn()
  let waitingForRoute = false
  environment.window.addEventListener("rf-route-refresh", (event) => { waitingForRoute = (event as CustomEvent<boolean>).detail })
  jest.mocked(useRouter).mockReturnValue({ refresh } as never)
  jest.mocked(useTransition).mockReturnValue([false, (action: () => void) => action()] as never)
  const view = mounted(() => { PwaRegister({ signedIn: false }); return [] })
  try {
    view.render()
    for (let i = 0; i < 3; i++) worker.dispatchEvent(Object.assign(new Event("message"), { data: { type: "rf-fresh", url: "/us" } }))
    await flush()
    expect(refresh).not.toHaveBeenCalled()
    expect(waitingForRoute).toBe(true)
    environment.document.visibilityState = "visible"
    environment.document.dispatchEvent(new Event("visibilitychange"))
    await flush()
    expect(refresh).toHaveBeenCalledTimes(1)
    view.unmount()
    worker.dispatchEvent(Object.assign(new Event("message"), { data: { type: "rf-fresh", url: "/us" } }))
    environment.document.dispatchEvent(new Event("visibilitychange"))
    await flush()
    expect(refresh).toHaveBeenCalledTimes(1)
  } finally {
    view.unmount()
    if (navigatorDescriptor) Object.defineProperty(global, "navigator", navigatorDescriptor)
    else Reflect.deleteProperty(global, "navigator")
  }
})


it("coalesces the initial request when React replays effects", async () => {
  jest.mocked(getRecentlyViewedCards).mockResolvedValue([card(27)])
  const view = mounted(() => RecentlyViewedSection({}).props.cards)
  view.render()
  view.replayEffects()
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  expect(view.render()).toEqual([card(27)])
  view.unmount()
})


it.each(["long-hide", "persisted-pageshow"])("holds both personal rails through delayed bag reconciliation after %s", async (trigger) => {
  let pending = false
  const refresh = jest.fn(() => { pending = true })
  jest.mocked(useRouter).mockReturnValue({ refresh } as never)
  jest.mocked(useTransition).mockImplementation(() => [pending, (action: () => void) => action()] as never)
  jest.mocked(getForYou).mockResolvedValue({ items: [card(27)], personalized: true, based_on: { purchases: false, viewed: true } })
  jest.mocked(getRecentlyViewedCards).mockResolvedValue([card(27)])
  const bag = mounted(() => { BagProvider({ cart: null, orderMinimum: 0, upsellFeatured: [], upsellCheap: [], children: null }); return [] })
  const forYou = mounted(() => ForYouSection({}).props.cards)
  const recent = mounted(() => RecentlyViewedSection({}).props.cards)
  // Child effects can subscribe before the bag's return listener.
  forYou.render()
  recent.render()
  bag.render()
  await flush()
  expect(getForYou).toHaveBeenCalledTimes(1)
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  Object.assign(document, { visibilityState: "hidden" })
  document.dispatchEvent(new Event("visibilitychange"))
  jest.advanceTimersByTime(31_000)
  Object.assign(document, { visibilityState: "visible" })
  if (trigger === "long-hide") document.dispatchEvent(new Event("visibilitychange"))
  else window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))
  window.dispatchEvent(new Event("focus"))
  bag.render()
  expect(refresh).toHaveBeenCalledTimes(1)
  jest.advanceTimersByTime(500)
  for (let i = 0; i < 8; i++) await Promise.resolve()
  expect(getForYou).toHaveBeenCalledTimes(1)
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  jest.mocked(useContext).mockReturnValue("request-two:2")
  forYou.render()
  recent.render()
  pending = false
  bag.render()
  await flush()
  expect(getForYou).toHaveBeenCalledTimes(2)
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(2)
  expect(forYou.render()).toEqual([card(27)])
  expect(recent.render()).toEqual([card(27)])
  bag.unmount()
  forYou.unmount()
  recent.unmount()
})


it("keeps overlapping route callers and newly mounted rails held until the final completion", async () => {
  let firstPending = false
  let secondPending = false
  const refresh = jest.fn()
  jest.mocked(useRouter).mockReturnValue({ refresh } as never)
  let firstRefresh: () => void = () => undefined
  let secondRefresh: () => void = () => undefined
  const first = mounted(() => { firstRefresh = useRouteRefresh(); return [] })
  const second = mounted(() => { secondRefresh = useRouteRefresh(); return [] })
  jest.mocked(useTransition).mockImplementation(() => [firstPending, (action: () => void) => { firstPending = true; action() }] as never)
  first.render()
  firstRefresh()
  first.render()
  jest.mocked(useTransition).mockImplementation(() => [secondPending, (action: () => void) => { secondPending = true; action() }] as never)
  second.render()
  secondRefresh()
  second.render()
  const releaseQueued = holdRouteRefresh()
  jest.mocked(getRecentlyViewedCards).mockResolvedValue([card(27)])
  const recent = mounted(() => RecentlyViewedSection({}).props.cards)
  recent.render()
  await flush()
  expect(getRecentlyViewedCards).not.toHaveBeenCalled()
  firstPending = false
  jest.mocked(useTransition).mockImplementation(() => [firstPending, (action: () => void) => action()] as never)
  first.render()
  releaseQueued()
  releaseQueued()
  expect(routeRefreshPending()).toBe(true)
  await flush()
  expect(getRecentlyViewedCards).not.toHaveBeenCalled()
  // Reconciled props must also stay held while another route is pending.
  jest.mocked(useContext).mockReturnValue("request-two:0")
  recent.render()
  await flush()
  expect(getRecentlyViewedCards).not.toHaveBeenCalled()
  second.unmount()
  expect(routeRefreshPending()).toBe(false)
  await flush()
  expect(getRecentlyViewedCards).toHaveBeenCalledTimes(1)
  recent.unmount()
  first.unmount()
})
