import { rankRows, sortRanked } from "../rank"
import { buildQueryTokens } from "../query"
import { searchRow } from "./fixtures"

function order(q: string, rows: ReturnType<typeof searchRow>[]) {
  const tokens = buildQueryTokens(q)
  return sortRanked(rankRows(rows, tokens, q), "relevance").map((r) => `${r.row.title}${r.row.in_stock ? "" : " (oos)"}`)
}

describe("instant ranking", () => {
  it("puts an exact title first, then a title that starts with it, then others in the title", () => {
    const rows = [
      searchRow({ title: "Gelato Cake Slushy" }, [true]),
      searchRow({ title: "Blue Gelato" }, [true]),
      searchRow({ title: "Gelato" }, [true]),
      searchRow({ title: "Gelato 33" }, [true]),
    ]
    expect(order("gelato", rows)).toEqual(["Gelato", "Gelato 33", "Gelato Cake Slushy", "Blue Gelato"])
  })

  it("ranks title above brand above category / line above description only", () => {
    const rows = [
      searchRow({ title: "Sunset Sherbet", meta: "vapes cartridge" }, [true]),
      searchRow({ title: "Sunset Sherbet", brand: "Jeeter" }, [true], { handle: "brand" }),
      searchRow({ title: "Jeeter Juice" }, [true]),
      searchRow({ title: "Some Strain", meta: "baby jeeter pre rolls" }, [true]),
      searchRow({ title: "Other Product" }, [true]),
    ]
    expect(order("jeeter", rows)[0]).toBe("Jeeter Juice")
    const detail = sortRanked(rankRows(rows, buildQueryTokens("jeeter"), "jeeter"), "relevance")
    expect(detail[1].row.brand).toBe("Jeeter")
    expect(detail[2].row.title).toBe("Some Strain")
    expect(detail[3].row.title).toBe("Other Product")
  })

  it("puts in-stock first among similar matches, but an out-of-stock exact title still wins", () => {
    const rows = [
      searchRow({ title: "Wedding Cake Bites", in_stock: false }, [true]),
      searchRow({ title: "Wedding Cake Vape", in_stock: true }, [true]),
      searchRow({ title: "Wedding Cake", in_stock: false }, [true]),
      searchRow({ title: "Wedding Cake Gummies", in_stock: true }, [true]),
    ]
    const result = order("wedding cake", rows)
    expect(result[0]).toBe("Wedding Cake (oos)")
    expect(result.slice(1, 3).sort()).toEqual(["Wedding Cake Gummies", "Wedding Cake Vape"])
    expect(result[3]).toBe("Wedding Cake Bites (oos)")
  })

  it("prefers rows that match every word", () => {
    const rows = [
      searchRow({ title: "Blue Magic" }, [true, false]),
      searchRow({ title: "Blue Dream" }, [true, true]),
      searchRow({ title: "Dream Catcher" }, [false, true]),
    ]
    const ranked = sortRanked(rankRows(rows, buildQueryTokens("blue dream"), "blue dream"), "relevance")
    expect(ranked[0].row.title).toBe("Blue Dream")
    expect(ranked[0].title_match).toBe("exact")
    expect(ranked[0].coverage).toBe(1)
    expect(ranked.at(-1)?.coverage).toBe(0.5)
  })

  it("applies explicit sorts after stock", () => {
    const rows = [
      searchRow({ title: "A", price: 50 }, [true]),
      searchRow({ title: "B", price: 20, in_stock: false }, [true]),
      searchRow({ title: "C", price: 30 }, [true]),
    ]
    const ranked = sortRanked(rankRows(rows, buildQueryTokens("x"), "x"), "price_asc")
    expect(ranked.map((r) => r.row.title)).toEqual(["C", "A", "B"])
  })
})
