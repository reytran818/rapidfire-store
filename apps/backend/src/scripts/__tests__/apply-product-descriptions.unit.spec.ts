import {
  DESCRIPTION_SOURCE,
  decideProductUpdate,
  hashText,
  parseRecords,
} from "../apply-product-descriptions"

jest.mock("@medusajs/medusa/core-flows", () => ({
  updateProductsWorkflow: jest.fn(),
}))

const NOW = "2026-10-11T00:00:00.000Z"
const record = { description: "New description.", subtitle: "New subtitle" }

function generatedProduct(
  description = "Old generated.",
  subtitle = "Old subtitle",
  extra: Record<string, unknown> = {}
) {
  return {
    description,
    subtitle,
    metadata: {
      legacy_id: "p1",
      description_source: "generated-v0",
      description_generated_hash: hashText("Old generated."),
      subtitle_generated_hash: hashText("Old subtitle"),
      ...extra,
    },
  }
}

describe("decideProductUpdate", () => {
  it("fills an empty description and subtitle and records the source", () => {
    for (const empty of [null, undefined, "", "  "]) {
      const d = decideProductUpdate(
        { description: empty, subtitle: empty, metadata: { legacy_id: "p1" } },
        record,
        NOW
      )
      expect(d.action).toBe("update")
      if (d.action !== "update") return
      expect(d.update.description).toBe("New description.")
      expect(d.update.subtitle).toBe("New subtitle")
      expect(d.update.metadata).toMatchObject({
        legacy_id: "p1",
        description_source: DESCRIPTION_SOURCE,
        description_generated_at: NOW,
      })
    }
  })

  it("handles a product with no metadata at all", () => {
    const d = decideProductUpdate({ description: null, subtitle: null, metadata: null }, record, NOW)
    expect(d.action).toBe("update")
  })

  it("never overwrites a human-written description or its subtitle", () => {
    for (const metadata of [
      {},
      null,
      { description_source: "human" },
      { description_source: "convex" },
      { description_source: "manual-generated" },
    ]) {
      const d = decideProductUpdate(
        { description: "Written by staff", subtitle: null, metadata },
        record,
        NOW
      )
      expect(d).toEqual({ action: "skip", reason: "human_description" })
    }
  })

  it("keeps a staff-written subtitle when only the description is empty, and keeps protecting it", () => {
    const first = decideProductUpdate(
      { description: "", subtitle: "Staff subtitle", metadata: {} },
      record,
      NOW
    )
    expect(first.action).toBe("update")
    if (first.action !== "update") return
    expect(first.update.description).toBe("New description.")
    expect(first.update).not.toHaveProperty("subtitle")
    expect(first.update.metadata.subtitle_generated_hash).toBe("kept")

    // After that write the product looks like this; a new version must not touch the subtitle.
    const second = decideProductUpdate(
      {
        description: "New description.",
        subtitle: "Staff subtitle",
        metadata: first.update.metadata,
      },
      { description: "Newer description.", subtitle: "Newer subtitle" },
      NOW
    )
    expect(second.action).toBe("update")
    if (second.action !== "update") return
    expect(second.update.description).toBe("Newer description.")
    expect(second.update).not.toHaveProperty("subtitle")
  })

  it("refreshes text this script wrote earlier", () => {
    const d = decideProductUpdate(generatedProduct(), record, NOW)
    expect(d.action).toBe("update")
    if (d.action !== "update") return
    expect(d.update.description).toBe("New description.")
    expect(d.update.subtitle).toBe("New subtitle")
    expect(d.update.metadata.description_source).toBe(DESCRIPTION_SOURCE)
    expect(d.update.metadata.description_generated_hash).toBe(hashText("New description."))
  })

  it("refreshes generated text that has no stored hashes", () => {
    const d = decideProductUpdate(
      {
        description: "Old generated.",
        subtitle: "",
        metadata: { description_source: "generated-v1" },
      },
      record,
      NOW
    )
    expect(d.action).toBe("update")
  })

  it("leaves generated text alone once a person edited it", () => {
    expect(
      decideProductUpdate(generatedProduct("Edited by staff."), record, NOW)
    ).toEqual({ action: "skip", reason: "edited_after_generation" })
  })

  it("keeps an edited subtitle on a generated product but refreshes the description", () => {
    const d = decideProductUpdate(generatedProduct("Old generated.", "Edited subtitle"), record, NOW)
    expect(d.action).toBe("update")
    if (d.action !== "update") return
    expect(d.update.description).toBe("New description.")
    expect(d.update).not.toHaveProperty("subtitle")
    expect(d.update.metadata.subtitle_generated_hash).toBe("kept")
  })

  it("is idempotent: applying the result and running again changes nothing", () => {
    const first = decideProductUpdate(
      { description: null, subtitle: null, metadata: { legacy_id: "p1" } },
      record,
      NOW
    )
    expect(first.action).toBe("update")
    if (first.action !== "update") return
    const after = {
      description: first.update.description,
      subtitle: first.update.subtitle,
      metadata: first.update.metadata,
    }
    expect(decideProductUpdate(after, record, "2027-01-01T00:00:00.000Z")).toEqual({
      action: "unchanged",
    })
  })

  it("preserves unrelated metadata", () => {
    const d = decideProductUpdate(
      { description: null, subtitle: null, metadata: { legacy_id: "p1", unit: "oz" } },
      record,
      NOW
    )
    expect(d.action).toBe("update")
    if (d.action !== "update") return
    expect(d.update.metadata).toMatchObject({ legacy_id: "p1", unit: "oz" })
  })
})

describe("parseRecords", () => {
  const good = {
    product_id: "prod_1",
    handle: "h",
    legacy_id: "p1",
    subtitle: "Flower · 3.5 g",
    description: "Text.",
    facts_used: [],
    confidence: "high",
  }

  it("reads valid lines and counts invalid ones without throwing", () => {
    const text = [
      JSON.stringify(good),
      "",
      "not json",
      JSON.stringify({ ...good, description: "   " }),
      JSON.stringify({ ...good, subtitle: "" }),
      JSON.stringify({ ...good, description: "x".repeat(2001) }),
      JSON.stringify({ ...good, product_id: 5 }),
    ].join("\n")
    const { records, invalid } = parseRecords(text)
    expect(records).toHaveLength(1)
    expect(records[0].handle).toBe("h")
    expect(invalid).toBe(5)
  })

  it("accepts a null legacy_id", () => {
    expect(parseRecords(JSON.stringify({ ...good, legacy_id: null })).records).toHaveLength(1)
  })
})
