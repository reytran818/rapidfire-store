import { dealsRoutes } from "../routes"

const entry = () => (dealsRoutes as any[]).find((r) => r.matcher === "/store/carts/:id/tip")
const call = async (id: string) => {
  const res: any = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  // No client address at all: a bare request object.
  await entry().middlewares[0]({ params: { id }, headers: {}, socket: {} } as never, res, next)
  return { limited: res.status.mock.calls[0]?.[0] === 429, passed: next.mock.calls.length > 0 }
}

describe("cart tip limits", () => {
  it("limits one cart on its own, and does not skip limiting when the address is missing", async () => {
    let hit: boolean[] = []
    for (let i = 0; i < 25; i++) hit.push((await call("cart_same")).limited)
    expect(hit.slice(0, 20).every((x) => !x)).toBe(true)
    expect(hit[24]).toBe(true) // per cart
    // Other carts without any address still pass: the shared bucket is 10x larger, so 100 carts in a minute all get an answer.
    const others: boolean[] = []
    for (let i = 0; i < 100; i++) others.push((await call(`cart_${i}`)).limited)
    expect(others.some(Boolean)).toBe(false)
    // The same cart stays limited.
    expect((await call("cart_same")).limited).toBe(true)
  })
})
