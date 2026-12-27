jest.mock("react", () => ({ ...jest.requireActual("react"), useLayoutEffect: jest.fn(), useEffect: jest.fn(), useState: jest.fn(), useRef: jest.fn(), useContext: jest.fn() }))
jest.mock("@lib/context/live-context", () => jest.requireActual("@lib/context/__tests__/plain-context"))
jest.mock("@lib/hooks/use-age-ok", () => ({ useAgeOk: () => true }))
jest.mock("@modules/personal/rec-section", () => ({ __esModule: true, default: () => null }))
jest.mock("@lib/data/recommendations", () => ({
  getForYou: jest.fn(), getRecentlyViewedCards: jest.fn(), readRecentlyViewed: jest.fn(), onRecentlyViewedChange: jest.fn(),
}))
import { useLayoutEffect, useEffect, useState, useRef, useContext } from "react"
import {
  getForYou, getRecentlyViewedCards, readRecentlyViewed, onRecentlyViewedChange,
  type RecommendationCard, type ForYou,
} from "@lib/data/recommendations"
import ForYouSection from "../for-you-section"
import RecentlyViewedSection from "../recently-viewed-content"

const card = (price: number): RecommendationCard => ({
  id: "prod_example", handle: "example", title: "Example", thumbnail: null, brand: null,
  strain_type: null, tier: null, category: null, from_price: price, currency_code: "usd", in_stock: true, unit: null,
})
const personal = (cards: RecommendationCard[], personalized = true): ForYou => ({
  items: cards, personalized, based_on: { purchases: false, viewed: personalized },
})
const setCards = jest.fn()
let notify: () => void
let cleanup: (() => void) | undefined
const flush = async () => {
  jest.advanceTimersByTime(100)
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
const originalWindow = global.window
const originalDocument = global.document
const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((off) => off())
  jest.useRealTimers()
  Object.assign(global, { window: originalWindow, document: originalDocument })
})
beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(global, { window: new EventTarget(), document: Object.assign(new EventTarget(), { visibilityState: "visible" }) })
  jest.resetAllMocks()
  notify = () => undefined
  cleanup = undefined
  jest.mocked(useContext).mockReturnValue("request-one:0")
  jest.mocked(useRef).mockImplementation((initial: unknown) => ({ current: initial }) as never)
  jest.mocked(useState).mockReturnValue([[], setCards] as never)
  jest.mocked(useLayoutEffect).mockImplementation((effect) => {
    const result = effect()
    if (typeof result === "function") cleanups.push(result)
  })
  jest.mocked(useEffect).mockImplementation((effect) => {
    const result = effect()
    if (typeof result === "function") cleanups.push(result)
    cleanup = () => cleanups.splice(0).forEach((off) => off())
  })
  jest.mocked(readRecentlyViewed).mockReturnValue(["prod_example"])
  jest.mocked(onRecentlyViewedChange).mockImplementation((callback) => {
    notify = callback
    return () => undefined
  })
})

it("renders fresh For you server props while the personal flag is unchanged", () => {
  jest.mocked(useState).mockReturnValue([personal([card(40)]), setCards] as never)
  ForYouSection({ initial: personal([card(40)]) })
  const updated = ForYouSection({ initial: personal([card(27)]) })
  expect(updated.props.cards).toEqual([card(27)])
})

it.each([
  [true, true, "Based on what you bought and browsed."],
  [true, false, "Based on what you bought."],
  [false, true, "Based on what you browsed."],
  [false, false, undefined],
] as const)("describes the sources returned for purchases=%s and views=%s", (purchases, viewed, subtitle) => {
  const initial = { ...personal([card(27)]), based_on: { purchases, viewed } }
  expect(ForYouSection({ initial }).props.subtitle).toBe(subtitle)
})

describe.each(["for-you", "recently-viewed"])("%s client refresh", (rail) => {
  const expectedState = (cards: RecommendationCard[]) => rail === "for-you"
    ? cards.length ? personal(cards) : null
    : cards
  const mount = () => rail === "for-you" ? ForYouSection({}) : RecentlyViewedSection({})
  const respond = (cards: RecommendationCard[]) => rail === "for-you"
    ? jest.mocked(getForYou).mockResolvedValueOnce(personal(cards, cards.length > 0))
    : jest.mocked(getRecentlyViewedCards).mockResolvedValueOnce(cards)
  const request = () => rail === "for-you" ? getForYou : getRecentlyViewedCards

  it.each(["price-change", "lookup-failure", "sell-out", "restock"])("refreshes unchanged browsing ids after %s", async (state) => {
    const warm = state === "restock" ? [] : [card(40)]
    respond(warm)
    mount()
    await flush()
    const current = state === "lookup-failure" || state === "sell-out" ? [] : [card(27)]
    respond(current)
    notify()
    await flush()
    expect(request()).toHaveBeenCalledTimes(2)
    expect(setCards).toHaveBeenLastCalledWith(expectedState(current))
    cleanup?.()
  })

  it("ignores an old response arriving after a newer refresh", async () => {
    let finish: (cards: RecommendationCard[]) => void = () => undefined
    const slow = new Promise<RecommendationCard[]>((resolve) => { finish = resolve })
    if (rail === "for-you") jest.mocked(getForYou).mockReturnValueOnce(slow.then((cards) => personal(cards)))
    else jest.mocked(getRecentlyViewedCards).mockReturnValueOnce(slow)
    mount()
    await flush()
    respond([card(27)])
    notify()
    await flush()
    expect(request()).toHaveBeenCalledTimes(1)
    finish([card(40)])
    await flush()
    await flush()
    expect(setCards).toHaveBeenLastCalledWith(expectedState([card(27)]))
    cleanup?.()
  })
})
