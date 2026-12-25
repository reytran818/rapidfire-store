jest.mock("react", () => ({ ...jest.requireActual("react"), useLayoutEffect: jest.fn(), useEffect: jest.fn(), useState: jest.fn(), useRef: jest.fn(), useContext: jest.fn() }))
jest.mock("@lib/context/live-context", () => jest.requireActual("@lib/context/__tests__/plain-context"))
jest.mock("@lib/data/recommendations", () => ({ getAlsoBought: jest.fn() }))
import { useLayoutEffect, useEffect, useState, useRef, useContext } from "react"
import { getAlsoBought, type RecommendationCard } from "@lib/data/recommendations"
import { useAlsoBought } from "../use-also-bought"

const setCards = jest.fn()
let cleanup: (() => void) | undefined
const card = (price: number): RecommendationCard => ({
  id: "prod_example", handle: "example", title: "Example", thumbnail: null, brand: null,
  strain_type: null, tier: null, category: null, from_price: price, currency_code: "usd",
  in_stock: true, unit: null,
})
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
})

it.each(["price-change", "lookup-failure", "sell-out", "restock"])("refetches a reopened rail after %s instead of restoring browser-memory prices", async (scenario) => {
  const warm = scenario === "restock" ? [] : [card(40)]
  jest.mocked(getAlsoBought).mockResolvedValueOnce(warm)
  useAlsoBought(scenario)
  await flush()
  expect(setCards).toHaveBeenLastCalledWith(warm)
  cleanup?.()
  useAlsoBought(scenario, false)
  const current = scenario === "lookup-failure" || scenario === "sell-out" ? [] : [card(27)]
  jest.mocked(getAlsoBought).mockResolvedValueOnce(current)
  useAlsoBought(scenario)
  await flush()
  expect(getAlsoBought).toHaveBeenCalledTimes(2)
  expect(setCards).toHaveBeenLastCalledWith(current)
})

it("clears old product cards while loading the next product and ignores an abandoned response", async () => {
  jest.mocked(getAlsoBought).mockResolvedValueOnce([card(40)])
  useAlsoBought("prod_first")
  await flush()
  cleanup?.()
  let finish: (cards: RecommendationCard[]) => void = () => undefined
  jest.mocked(getAlsoBought).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  useAlsoBought("prod_second")
  await flush()
  expect(setCards).toHaveBeenLastCalledWith([])
  cleanup?.()
  jest.mocked(getAlsoBought).mockResolvedValueOnce([card(27)])
  useAlsoBought("prod_third")
  await flush()
  finish([card(40)])
  await flush()
  expect(setCards).toHaveBeenLastCalledWith([card(27)])
})
