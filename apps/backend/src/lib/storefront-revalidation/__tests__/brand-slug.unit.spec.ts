import { brandSlug, splitBrands } from "../brand-slug"
import { resolveChange, type GraphQuery, type GraphRow } from "../resolve"

it("lowercases and trims, and refuses shapes the storefront never serves", () => {
  expect(brandSlug("  Raw-Garden ")).toBe("raw-garden")
  expect(brandSlug("a_b")).toBeNull()
  expect(brandSlug("x.y")).toBeNull()
  expect(brandSlug("")).toBeNull()
  expect(brandSlug(7)).toBeNull()
})

it("splits stored brands into slugs and dropped raw values", () => {
  expect(splitBrands(["Raw-Garden", "raw-garden", "a_b", " ", null])).toEqual({ slugs: ["raw-garden"], dropped: ["a_b"] })
})

it("purge names the lowercase brand page for a mixed-case stored brand and drops invalid ones without throwing", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
  const product = { id: "prod_a", handle: "alpha", categories: [], strain_profile: { brands: ["Raw-Garden", "a_b"] } }
  const query = { graph: jest.fn(async () => ({ data: [product] as GraphRow[] })) } as unknown as GraphQuery
  const result = await resolveChange(query, [{ name: "product.updated", id: "prod_a" }])
  expect(result.brands).toEqual(["raw-garden"])
  expect(warn).toHaveBeenCalled()
  warn.mockRestore()
})
