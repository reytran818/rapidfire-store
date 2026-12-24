import { applyChanges, buildChanges, changesToPatch, valuesEqual } from "../diff"
import { emptyLabState } from "../types"

describe("buildChanges", () => {
  const before = {
    ...emptyLabState(),
    thc_percentage: 20,
    effects: ["relaxed"],
    coa_url: "https://x.example.com/a.pdf",
  }

  it("returns only fields that differ", () => {
    const changes = buildChanges(before, {
      thc_percentage: 20,
      cbd_percentage: 0.5,
      effects: ["relaxed", "happy"],
    })
    expect(changes).toEqual([
      { field: "cbd_percentage", before: null, after: 0.5, action: "set" },
      { field: "effects", before: ["relaxed"], after: ["relaxed", "happy"], action: "set" },
    ])
  })

  it("is empty when the file repeats what is stored", () => {
    expect(buildChanges(before, { thc_percentage: 20, effects: ["relaxed"] })).toEqual([])
  })

  it("turns null into a clear, with an empty list for list fields", () => {
    const changes = buildChanges(before, { thc_percentage: null, effects: null, cbd_percentage: null })
    expect(changes).toEqual([
      { field: "thc_percentage", before: 20, after: null, action: "clear" },
      { field: "effects", before: ["relaxed"], after: [], action: "clear" },
    ])
  })

  it("compares lists in order", () => {
    expect(valuesEqual(["a", "b"], ["b", "a"])).toBe(false)
    expect(valuesEqual([], null)).toBe(true)
    expect(valuesEqual(undefined, null)).toBe(true)
  })

  it("round trips through changesToPatch and applyChanges", () => {
    const changes = buildChanges(before, { thc_percentage: null, lab_name: "Lab" })
    expect(changesToPatch(changes)).toEqual({ thc_percentage: null, lab_name: "Lab" })
    const after = applyChanges(before, changes)
    expect(after.thc_percentage).toBeNull()
    expect(after.lab_name).toBe("Lab")
    expect(after.effects).toEqual(["relaxed"])
  })
})
