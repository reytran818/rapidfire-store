import {
  normaliseStrainType,
  normaliseTerm,
  normaliseTermList,
  slugifyTerm,
} from "../vocab"

describe("slugifyTerm", () => {
  it("lowercases, trims and joins words with underscores", () => {
    expect(slugifyTerm("  Body High ")).toBe("body_high")
    expect(slugifyTerm("body-high")).toBe("body_high")
  })

  it("spells out greek letters used on certificates", () => {
    expect(slugifyTerm("β-Caryophyllene")).toBe("beta_caryophyllene")
    expect(slugifyTerm("α-Pinene")).toBe("alpha_pinene")
  })
})

describe("normaliseTerm", () => {
  it("maps synonyms to the controlled term", () => {
    expect(normaliseTerm("effects", "Uplifting")?.term).toBe("uplifted")
    expect(normaliseTerm("effects", "relaxing")?.term).toBe("relaxed")
    expect(normaliseTerm("terpenes", "Beta-Caryophyllene")?.term).toBe("caryophyllene")
    expect(normaliseTerm("terpenes", "β-Myrcene")?.term).toBe("myrcene")
  })

  it("marks terms outside the vocabulary as unknown", () => {
    expect(normaliseTerm("effects", "Uplifted")).toMatchObject({ known: true, synonym: false })
    expect(normaliseTerm("effects", "zesty")).toMatchObject({ term: "zesty", known: false })
  })

  it("returns null for empty input", () => {
    expect(normaliseTerm("effects", "  ")).toBeNull()
    expect(normaliseTerm("effects", "!!")).toBeNull()
  })
})

describe("normaliseTermList", () => {
  it("splits on semicolons, commas and pipes, trims and dedupes", () => {
    const result = normaliseTermList("effects", "Relaxed; relaxing, Uplifting | uplifted")
    expect(result.terms).toEqual(["relaxed", "uplifted"])
    expect(result.duplicates).toEqual(["relaxed", "uplifted"])
  })

  it("keeps unknown words but reports them", () => {
    const result = normaliseTermList("terpenes", ["Limonene", "Wonderene"])
    expect(result.terms).toEqual(["limonene", "wonderene"])
    expect(result.unknown).toEqual(["wonderene"])
  })

  it("reports synonym replacements", () => {
    const result = normaliseTermList("effects", "uplifting")
    expect(result.renamed).toEqual([{ from: "uplifting", to: "uplifted" }])
  })

  it("accepts arrays", () => {
    expect(normaliseTermList("effects", [" Happy ", "HAPPY"]).terms).toEqual(["happy"])
  })
})

describe("normaliseStrainType", () => {
  it.each([
    ["Indica", "indica"],
    ["SATIVA", "sativa"],
    ["hybrid", "hybrid"],
    ["cbd", "cbd"],
    ["indica-leaning", "indica"],
    ["indica-dominant", "indica"],
    ["Sativa Dominant", "sativa"],
    ["sativa_leaning", "sativa"],
    ["balanced-hybrid", "hybrid"],
    ["High CBD", "cbd"],
  ])("%s -> %s", (input, expected) => {
    expect(normaliseStrainType(input)).toBe(expected)
  })

  it("rejects unknown values", () => {
    expect(normaliseStrainType("-")).toBeNull()
    expect(normaliseStrainType("purple")).toBeNull()
    expect(normaliseStrainType("")).toBeNull()
  })
})
