import { emptyLabState } from "../types"
import { onlyLabData, profileToMeta, profileToState, toDbValues } from "../profile"

describe("profile mapping", () => {
  it("maps a stored profile into lab state", () => {
    const state = profileToState({
      thc_percentage: 22.5,
      cbd_percentage: null,
      effects: ["relaxed"],
      lab_tested_at: new Date("2026-03-15T00:00:00Z"),
      coa_url: "https://x.example.com/a.pdf",
      strain_type: "",
    })
    expect(state).toMatchObject({
      thc_percentage: 22.5,
      cbd_percentage: null,
      effects: ["relaxed"],
      terpenes: [],
      lab_tested_at: "2026-03-15",
      strain_type: null,
    })
  })

  it("maps a missing profile to an empty state", () => {
    expect(profileToState(null)).toEqual(emptyLabState())
    expect(profileToMeta(null)).toEqual({ data_source: null, updated_by: null, lab_updated_at: null })
  })

  it("detects profiles that hold legacy data", () => {
    expect(onlyLabData({ tier: null, brands: [], rating: null, limited: false })).toBe(true)
    expect(onlyLabData({ brands: ["Acme"] })).toBe(false)
    expect(onlyLabData({ rating: 4.5 })).toBe(false)
  })

  it("converts state values for the database", () => {
    expect(
      toDbValues({ lab_tested_at: "2026-03-15", effects: null, thc_percentage: null, lab_updated_at: "2026-10-11T10:00:00.000Z" })
    ).toEqual({
      lab_tested_at: new Date("2026-03-15T00:00:00.000Z"),
      effects: [],
      thc_percentage: null,
      lab_updated_at: new Date("2026-10-11T10:00:00.000Z"),
    })
  })
})
