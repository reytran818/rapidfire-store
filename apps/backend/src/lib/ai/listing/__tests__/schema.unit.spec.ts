import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { normaliseExtraction, parsePrintedNumber } from "../normalise"
import { ListingCopySchema, ListingExtractionSchema, PhotoScanSchema } from "../schema"
import { cartExtraction, emptyExtraction, gummyExtraction, notFound } from "./fixtures"

function walk(node: unknown, visit: (n: Record<string, unknown>) => void) {
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit))
  } else if (node && typeof node === "object") {
    visit(node as Record<string, unknown>)
    Object.values(node).forEach((child) => walk(child, visit))
  }
}

describe("listing output schemas", () => {
  it.each([
    ["extraction", ListingExtractionSchema],
    ["copy", ListingCopySchema],
    ["scan", PhotoScanSchema],
  ])("%s: strict JSON schema without union types", (_name, schema) => {
    const format = zodOutputFormat(schema as never)
    expect(format.type).toBe("json_schema")
    let unions = 0
    walk(format.schema, (n) => {
      if ("anyOf" in n || "oneOf" in n || Array.isArray(n.type)) unions++
      if (n.type === "object") {
        expect(n.additionalProperties).toBe(false)
        expect((n.required as string[]).sort()).toEqual(Object.keys(n.properties as object).sort())
      }
    })
    expect(unions).toBe(0)
  })

  it("parses a valid answer and rejects a missing field or bad enum", () => {
    const format = zodOutputFormat(ListingExtractionSchema)
    expect(format.parse(JSON.stringify(cartExtraction())).brand.value).toBe("SAMPLEBRAND")
    const missing = { ...cartExtraction() } as Record<string, unknown>
    delete missing.government_warning
    expect(() => format.parse(JSON.stringify(missing))).toThrow()
    expect(() => format.parse(JSON.stringify({ ...cartExtraction(), format: "salad" }))).toThrow()
  })
})

describe("absence handling (normaliseExtraction)", () => {
  it("turns not-found values into null, never a guess", () => {
    const read = normaliseExtraction(emptyExtraction(), 1)
    expect(read.brand).toBeNull()
    expect(read.product_name).toBeNull()
    expect(read.strain_name).toBeNull()
    expect(read.net_weight).toBeNull()
    expect(read.unit_count).toBeNull()
    expect(read.strain_type).toBeNull()
    expect(read.batch_or_lot).toBeNull()
    expect(read.packaged_on).toBeNull()
    expect(read.flavour).toBeNull()
    expect(read.potency).toEqual([])
  })

  it("treats found=true with an empty value as absent", () => {
    const out = { ...emptyExtraction(), brand: { found: true, value: "  ", image: 1, confidence: 0.9 } }
    expect(normaliseExtraction(out, 1).brand).toBeNull()
  })

  it("keeps printed values with their photo and a clamped confidence", () => {
    const out = cartExtraction()
    out.brand = { found: true, value: "SAMPLEBRAND", image: 1, confidence: 1.7 }
    const read = normaliseExtraction(out, 2)
    expect(read.brand).toEqual({ value: "SAMPLEBRAND", as_printed: "SAMPLEBRAND", image: 1, confidence: 1 })
    expect(read.net_weight).toMatchObject({ value: 1, unit: "g", image: 2 })
    expect(read.strain_type).toMatchObject({ value: "hybrid", as_printed: "Hybrid" })
    expect(read.packaged_on).toMatchObject({ iso: "2026-09-01", as_printed: "09/01/2026" })
  })

  it("drops photo numbers that were never sent", () => {
    const out = cartExtraction()
    out.brand = { found: true, value: "SAMPLEBRAND", image: 7, confidence: 0.9 }
    out.photos.push({ image: 9, view: "front", label_legibility: "clear", visible_description: "x" })
    const read = normaliseExtraction(out, 2)
    expect(read.brand?.image).toBeNull()
    expect(read.photos.map((p) => p.image)).toEqual([1, 2])
  })

  it("a strain type that is not printed stays empty", () => {
    const out = { ...cartExtraction(), strain_type: { value: "not_printed" as const, as_printed: "", image: 0, confidence: 0 } }
    expect(normaliseExtraction(out, 2).strain_type).toBeNull()
    // An enum value without the printed word is not trusted either.
    const unprinted = { ...cartExtraction(), strain_type: { value: "indica" as const, as_printed: "", image: 1, confidence: 0.9 } }
    expect(normaliseExtraction(unprinted, 2).strain_type).toBeNull()
  })

  it("rejects an invalid iso date but keeps the printed text", () => {
    const out = { ...cartExtraction(), packaged_on: { found: true, value_as_printed: "13/45/2026", iso_date: "2026-13-45", image: 2, confidence: 0.6 } }
    expect(normaliseExtraction(out, 2).packaged_on).toMatchObject({ iso: null, as_printed: "13/45/2026" })
  })

  it("empties everything when the photos are not product packaging", () => {
    const out = { ...cartExtraction(), is_cannabis_product_packaging: false }
    const read = normaliseExtraction(out, 2)
    expect(read.is_product_packaging).toBe(false)
    expect(read.brand).toBeNull()
    expect(read.potency).toEqual([])
    expect(read.format).toBe("unknown")
  })

  it("keeps potency as printed, ND or <LOQ is never a number", () => {
    const out = gummyExtraction()
    out.potency_as_printed.push({ analyte: "cbd", label_as_printed: "CBD", value_as_printed: "<1", unit_as_printed: "mg", basis: "mg_per_unit", image: 1, confidence: 0.8 })
    const read = normaliseExtraction(out, 1)
    expect(read.potency.map((p) => p.value)).toEqual([10, 100, null])
    expect(read.potency[2].as_printed).toBe("<1")
  })

  it("parses printed numbers without inventing", () => {
    expect(parsePrintedNumber("3.5")).toBe(3.5)
    expect(parsePrintedNumber("1,000")).toBe(1000)
    expect(parsePrintedNumber("1/8")).toBe(0.125)
    expect(parsePrintedNumber("ND")).toBeNull()
    expect(parsePrintedNumber("<LOQ")).toBeNull()
    expect(parsePrintedNumber("")).toBeNull()
    expect(parsePrintedNumber("3.5g")).toBeNull()
  })

  it("does not invent a unit count from zero or fractions", () => {
    const out = { ...cartExtraction(), unit_count: { found: true, value_as_printed: "0.5", text_as_printed: "0.5", image: 1, confidence: 0.9 } }
    expect(normaliseExtraction(out, 2).unit_count).toBeNull()
    const absent = { ...cartExtraction(), brand: notFound() }
    expect(normaliseExtraction(absent, 2).brand).toBeNull()
  })
})
