import { MAX_OFFSET, loadAll, offsetAfterEmptyPage, pageFromQuery } from "../paging"

describe("pageFromQuery", () => {
  const opts = { defaultLimit: 25, maxLimit: 200 }

  it("uses the default limit and offset 0 when nothing is sent", () => {
    expect(pageFromQuery({}, opts)).toEqual({ limit: 25, offset: 0 })
  })

  it("reads limit and offset from the query", () => {
    expect(pageFromQuery({ limit: "10", offset: "30" }, opts)).toEqual({ limit: 10, offset: 30 })
  })

  it("caps the limit at the maximum", () => {
    expect(pageFromQuery({ limit: "5000" }, opts).limit).toBe(200)
  })

  it("falls back to the default for junk, zero or negative limits and offsets", () => {
    expect(pageFromQuery({ limit: "abc" }, opts).limit).toBe(25)
    expect(pageFromQuery({ limit: "0" }, opts).limit).toBe(25)
    expect(pageFromQuery({ limit: "-4" }, opts).limit).toBe(25)
    expect(pageFromQuery({ offset: "-1" }, opts).offset).toBe(0)
    expect(pageFromQuery({ offset: "2.7" }, opts).offset).toBe(2)
    expect(pageFromQuery({ offset: "x" }, opts).offset).toBe(0)
  })

  it("takes the first value when a parameter is repeated", () => {
    expect(pageFromQuery({ limit: ["7", "9"] as unknown as string }, opts).limit).toBe(7)
  })
})

describe("loadAll", () => {
  it("reads every row across batches and stops at the first short batch", async () => {
    const rows = Array.from({ length: 1234 }, (_, i) => i)
    const fetchPage = jest.fn(async (skip: number, take: number) => rows.slice(skip, skip + take))
    const out = await loadAll(fetchPage, 500)
    expect(out).toEqual(rows)
    expect(fetchPage.mock.calls).toEqual([
      [0, 500],
      [500, 500],
      [1000, 500],
    ])
  })

  it("makes one call and returns nothing for an empty table", async () => {
    const fetchPage = jest.fn(async () => [])
    await expect(loadAll(fetchPage, 500)).resolves.toEqual([])
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it("reads exactly one full batch with a following empty call", async () => {
    const rows = [1, 2]
    const fetchPage = jest.fn(async (skip: number, take: number) => rows.slice(skip, skip + take))
    await expect(loadAll(fetchPage, 2)).resolves.toEqual([1, 2])
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })
})

describe("offset cap", () => {
  it("caps a huge offset so it never reaches SQL as 1e+21", () => {
    expect(pageFromQuery({ offset: "1e21" }, { defaultLimit: 25, maxLimit: 200 }).offset).toBe(MAX_OFFSET)
  })
})

describe("offsetAfterEmptyPage", () => {
  it("steps back to the last page when approving the only row of page 2 empties it", () => {
    expect(offsetAfterEmptyPage(25, 0, 25, 25)).toBe(0)
    expect(offsetAfterEmptyPage(50, 0, 30, 25)).toBe(25)
  })
  it("goes to the first page when the count is zero or unknown (packing list empty page)", () => {
    expect(offsetAfterEmptyPage(50, 0, 0, 50)).toBe(0)
    expect(offsetAfterEmptyPage(50, 0, undefined, 50)).toBe(0)
  })
  it("does nothing while the page has rows or on the first page", () => {
    expect(offsetAfterEmptyPage(25, 3, 28, 25)).toBeNull()
    expect(offsetAfterEmptyPage(0, 0, 0, 25)).toBeNull()
  })
})
