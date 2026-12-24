/** @jest-environment jsdom */
import { clearRecentSearches, getRecentSearches, MAX_RECENT_SEARCHES, rememberSearch, subscribeRecentSearches } from "../recent-searches"

describe("recent searches (owner question 59, decided A: memory only, this tab)", () => {
  beforeEach(() => clearRecentSearches())

  it("keeps at most five, newest first, without duplicates (case and spacing folded)", () => {
    for (const term of ["flower", "gummies", "vape", "pre roll", "rosin", "  Flower "]) rememberSearch(term)
    expect(getRecentSearches()).toEqual(["Flower", "rosin", "pre roll", "vape", "gummies"])
    expect(MAX_RECENT_SEARCHES).toBe(5)
  })

  it("ignores blank and one-letter queries and trims long ones", () => {
    rememberSearch("   ")
    rememberSearch("a")
    rememberSearch("x".repeat(200))
    expect(getRecentSearches()).toEqual(["x".repeat(80)])
  })

  it("clears everything and tells subscribers", () => {
    const seen: number[] = []
    const stop = subscribeRecentSearches(() => seen.push(getRecentSearches().length))
    rememberSearch("flower")
    clearRecentSearches()
    stop()
    rememberSearch("vape")
    expect(seen).toEqual([1, 0])
  })

  it("stores nothing on the device", () => {
    const setItem = jest.spyOn(Storage.prototype, "setItem")
    rememberSearch("flower")
    expect(setItem).not.toHaveBeenCalled()
    expect(document.cookie).not.toContain("flower")
    setItem.mockRestore()
  })

  it("keeps a stable snapshot between changes (useSyncExternalStore safe)", () => {
    rememberSearch("flower")
    expect(getRecentSearches()).toBe(getRecentSearches())
  })
})
