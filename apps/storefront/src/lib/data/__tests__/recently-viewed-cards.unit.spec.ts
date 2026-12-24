jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://127.0.0.1:12130" }))

import { getRecentlyViewedCards, MAX_RECENTLY_VIEWED } from "../recommendations"

const originalFetch = global.fetch
const fetchMock = jest.fn()
beforeEach(() => {
  global.fetch = fetchMock
  fetchMock.mockReset().mockImplementation(async (_url, options) => ({
    ok: true,
    json: async () => ({ items: JSON.parse(options.body).product_ids.map((id: string) => ({ id, in_stock: false, from_price: 7 })) }),
  }))
})
afterAll(() => { global.fetch = originalFetch })

it("hydrates every distinct requested card beyond the endpoint batch limit", async () => {
  const ids = Array.from({ length: MAX_RECENTLY_VIEWED * 2 + 1 }, (_, i) => `product_${i}`)
  const cards = await getRecentlyViewedCards([...ids, ids[0], "?"])
  expect(cards.map((card) => card.id)).toEqual(ids)
  expect(cards[cards.length - 1]).toMatchObject({ in_stock: false, from_price: 7 })
  const batches = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).product_ids)
  expect(batches.flat()).toEqual(ids)
  expect(batches.every((batch) => batch.length <= MAX_RECENTLY_VIEWED)).toBe(true)
  expect(fetchMock.mock.calls.every(([, options]) => options.cache === "no-store")).toBe(true)
})

it("hides the rail if a later batch is unavailable", async () => {
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ items: [{ id: "product_0" }] }) })
    .mockResolvedValueOnce({ ok: false })
  expect(await getRecentlyViewedCards(Array.from({ length: 25 }, (_, i) => `product_${i}`))).toEqual([])
})
