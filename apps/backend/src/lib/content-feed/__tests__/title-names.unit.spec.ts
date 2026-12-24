import { screenPostCopy } from "../post-check"

const NOW = Date.UTC(2026, 9, 17)
const product = { new_since: null, in_stock: true }

describe("unmasked title screening", () => {
  it.each([
    ["Teen Flower", "minor_reference"],
    ["Ｔｅｅｎ Flower", "minor_reference"],
    ["High-School Flower", "minor_reference"],
    ["Pregnant Flower", "pregnancy"],
    ["Driving Flower", "driving"],
    ["Flower dot com", "spelled_contact"],
    ["CATALOG FLOWER", "shouting"],
    ["Flower staff@example.com", "contact_info"],
    ["Flower staff_test@example.com", "contact_info"],
    ["Flower @catalog", "contact_info"],
    [`Flower ${"1".repeat(10)}`, "contact_info"],
  ])("retains %s findings even when the post omits the title", (title, rule) => {
    for (const text of [`${title} is in stock`, "Flower is in stock"]) {
      const result = screenPostCopy(text, { title, product, now: NOW })
      const severity = ["spelled_contact", "shouting"].includes(rule) ? "flag" : "block"
      expect(result.violations).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule, severity }),
      ]))
      if (severity === "block") expect(result.blocked).toBe(true)
    }
  })

  it("screens review-specific title rules even when a catalog name matches", () => {
    const result = screenPostCopy("Teen Flower is in stock", {
      title: "Teen Flower", names: ["Teen"], product, now: NOW,
    })
    expect(result.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "minor_reference", severity: "block" }),
    ]))
  })

  it.each(["Candy Fumez", "Purple Nerds", "Sweet Tooth"])("keeps the one-use name exception for %s", (title) => {
    const result = screenPostCopy(`${title} is in stock`, { title, product, now: NOW })
    expect(result.blocked).toBe(false)
    expect(result.flagged).toBe(true)
    expect(result.violations.every((v) => v.severity === "flag")).toBe(true)
    expect(screenPostCopy(`${title}. ${title}.`, { title, now: NOW }).blocked).toBe(true)
  })

  it.each(["Flower is in stock", "Flower example.com is in stock"])("keeps a title's web link as a warning: %s", (text) => {
    const result = screenPostCopy(text, {
      title: "Flower example.com", product, now: NOW,
    })
    expect(result.blocked).toBe(false)
    expect(result.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "contact_info", severity: "flag", match: "example.com" }),
    ]))
  })
})

it("keeps known brand names exempt in both normalized and punctuation-preserving title checks", () => {
  expect(screenPostCopy("High-Grade Flower is in stock", {
    title: "High-Grade Flower", names: ["High-Grade"],
    product: { new_since: null, in_stock: true }, now: Date.UTC(2026, 9, 17),
  })).toEqual({ blocked: false, flagged: false, violations: [] })
})
