import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { normaliseOutput, parsePrintedNumber } from "../normalise"
import { CoaOutputSchema } from "../schema"
import { emptyOutput, flowerOutput, m, notFound, text, withPotency } from "./fixtures"

function walk(node: unknown, visit: (n: Record<string, unknown>) => void) {
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit))
  } else if (node && typeof node === "object") {
    visit(node as Record<string, unknown>)
    Object.values(node).forEach((child) => walk(child, visit))
  }
}

describe("COA output schema", () => {
  const format = zodOutputFormat(CoaOutputSchema)

  it("builds a strict JSON schema without union types (zod 4 + SDK helper)", () => {
    expect(format.type).toBe("json_schema")
    let unions = 0
    let objects = 0
    walk(format.schema, (n) => {
      if ("anyOf" in n || "oneOf" in n || Array.isArray(n.type)) {
        unions++
      }
      if (n.type === "object") {
        objects++
        expect(n.additionalProperties).toBe(false)
        expect((n.required as string[]).sort()).toEqual(Object.keys(n.properties as object).sort())
      }
    })
    expect(unions).toBe(0)
    expect(objects).toBeGreaterThan(5)
  })

  it("parses a valid answer with the SDK parser", () => {
    const parsed = format.parse(JSON.stringify(flowerOutput()))
    expect(parsed.potency.total_thc.measurements[0].value_as_printed).toBe("24.62")
  })

  it("rejects an answer missing a field or with a bad enum", () => {
    const missing = { ...flowerOutput() } as Record<string, unknown>
    delete missing.batch_id
    expect(() => format.parse(JSON.stringify(missing))).toThrow()
    const badEnum = { ...flowerOutput(), sample_category: "salad" }
    expect(() => format.parse(JSON.stringify(badEnum))).toThrow()
    expect(() => format.parse("{not json")).toThrow()
  })
})

describe("normaliseOutput", () => {
  it("turns not-found values into null, never into empty values", () => {
    const out = normaliseOutput(emptyOutput())
    expect(out.sample_name).toBeNull()
    expect(out.batch_id).toBeNull()
    expect(out.date_tested).toBeNull()
    expect(out.potency.total_thc).toBeNull()
    expect(out.safety.pesticides).toBeNull()
    expect(out.terpenes).toEqual([])
    expect(out.notes).toBeNull()
  })

  it("treats found=true with an empty value as not found", () => {
    const out = normaliseOutput({ ...emptyOutput(), lab_name: { found: true, value: "  ", page: 1, confidence: 0.9 } })
    expect(out.lab_name).toBeNull()
  })

  it("keeps the printed text, clamps confidence and drops page 0", () => {
    const out = normaliseOutput({
      ...emptyOutput(),
      lab_name: { found: true, value: "Example Labs", page: 0, confidence: 1.7 },
      batch_id: text("B-1", 2, -0.2),
      sample_name: notFound,
    })
    expect(out.lab_name).toEqual({ value: "Example Labs", as_printed: "Example Labs", page: null, confidence: 1 })
    expect(out.batch_id?.confidence).toBe(0)
    expect(out.batch_id?.page).toBe(2)
  })

  it("parses numbers from the printed text and never turns ND or <LOQ into 0", () => {
    let output = withPotency(emptyOutput(), "total_thc", "Total THC", [m("24.62 %", "%", "percent")])
    output = withPotency(output, "cbd", "CBD", [m("ND", "%", "percent")])
    output = withPotency(output, "cbda", "CBDa", [m("<0.10", "%", "percent")])
    const out = normaliseOutput(output)
    expect(out.potency.total_thc?.measurements[0].value).toBe(24.62)
    expect(out.potency.cbd?.measurements[0]).toMatchObject({ value: null, qualifier: "not_detected", as_printed: "ND" })
    expect(out.potency.cbda?.measurements[0]).toMatchObject({ value: null, qualifier: "below_loq" })
  })

  it("drops a total terpenes row", () => {
    const out = normaliseOutput(flowerOutput())
    expect(out.terpenes.map((t) => t.name)).not.toContain("Total Terpenes")
  })

  it.each([
    ["24.13", 24.13, null],
    ["1,250.5", 1250.5, null],
    ["0.41%", 0.41, null],
    ["n.d.", null, "not_detected"],
    ["<LOQ", null, "below_loq"],
    ["NT", null, "not_tested"],
    ["24.1 / 25", null, "unparsed"],
    ["", null, "unparsed"],
  ])("parsePrintedNumber(%p)", (raw, value, qualifier) => {
    expect(parsePrintedNumber(raw)).toEqual({ value, qualifier })
  })
})
