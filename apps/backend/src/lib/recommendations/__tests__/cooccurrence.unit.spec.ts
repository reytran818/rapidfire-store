import { computeCoOccurrence } from "../cooccurrence"

const o = (buyer: string, ...products: string[]) => ({ buyer, products })

describe("computeCoOccurrence ranking", () => {
  it("ranks partners by cosine similarity, then count, then id", () => {
    // A+B in 3 orders (B only ever bought with A), A+C in 3 orders (C is a best-seller bought 9 times).
    const orders = [
      o("1", "A", "B"),
      o("2", "A", "B"),
      o("3", "A", "B"),
      o("4", "A", "C"),
      o("5", "A", "C"),
      o("6", "A", "C"),
      ...["7", "8", "9", "10", "11", "12"].map((b) => o(b, "C")),
    ]
    const { co } = computeCoOccurrence(orders)
    expect(co.A.map((e) => e.id)).toEqual(["B", "C"])
    expect(co.A[0]).toMatchObject({ id: "B", count: 3 })
    expect(co.A[0].score).toBeGreaterThan(co.A[1].score)
    expect(co.B.map((e) => e.id)).toEqual(["A"])
  })

  it("breaks exact ties by id so the order is deterministic", () => {
    const orders = [o("1", "A", "Z", "M"), o("2", "A", "Z", "M")]
    const { co } = computeCoOccurrence(orders)
    expect(co.A.map((e) => e.id)).toEqual(["M", "Z"])
  })

  it("keeps at most maxPairsPerProduct partners", () => {
    const orders = [o("1", "A", "B", "C", "D"), o("2", "A", "B", "C", "D")]
    const { co } = computeCoOccurrence(orders, { maxPairsPerProduct: 2 })
    expect(co.A).toHaveLength(2)
  })

  it("skips bulk orders with more products than the cap", () => {
    const big = Array.from({ length: 40 }, (_, i) => `P${i}`)
    const { co } = computeCoOccurrence([o("1", ...big), o("2", ...big)])
    expect(co).toEqual({})
  })
})

describe("computeCoOccurrence minimum-count privacy rule", () => {
  it("drops a pair seen in only one order", () => {
    const { co } = computeCoOccurrence([o("1", "A", "B"), o("2", "A", "C")])
    expect(co).toEqual({})
  })

  it("drops a pair when two orders come from the same customer", () => {
    const { co } = computeCoOccurrence([o("same", "A", "B"), o("same", "A", "B")])
    expect(co).toEqual({})
  })

  it("keeps a pair from two orders by two different customers", () => {
    const { co } = computeCoOccurrence([o("one", "A", "B"), o("two", "A", "B")])
    expect(co.A).toEqual([expect.objectContaining({ id: "B", count: 2 })])
    expect(co.B).toEqual([expect.objectContaining({ id: "A", count: 2 })])
  })

  it("never exposes who bought: entries hold only id, count and score", () => {
    const { co } = computeCoOccurrence([o("alice", "A", "B"), o("bob", "A", "B")])
    expect(Object.keys(co.A[0]).sort()).toEqual(["count", "id", "score"])
    expect(JSON.stringify(co)).not.toMatch(/alice|bob/)
  })

  it("honours custom thresholds", () => {
    const orders = [o("1", "A", "B"), o("2", "A", "B"), o("3", "A", "B")]
    expect(computeCoOccurrence(orders, { minOrders: 4 }).co).toEqual({})
    expect(computeCoOccurrence(orders, { minOrders: 3, minCustomers: 3 }).co.A).toBeDefined()
    expect(computeCoOccurrence(orders, { minCustomers: 4 }).co).toEqual({})
  })
})

describe("computeCoOccurrence popularity", () => {
  it("counts a product only once at least two customers bought it", () => {
    const { popularity } = computeCoOccurrence([
      o("1", "A", "B"),
      o("2", "A"),
      o("3", "A"),
      o("1", "B"),
    ])
    expect(popularity).toEqual({ A: 3 })
  })
})
