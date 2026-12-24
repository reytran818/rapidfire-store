import { buildProductIndex, matchProduct } from "../match"
import { product } from "./helpers"

const catalog = [
  product("blue-dream", { legacy_id: "p111", skus: ["BD-1", "BD-2"] }),
  product("og-kush", { legacy_id: "p222", skus: ["OG-1"] }),
  product("twin-a", { legacy_id: "p333", skus: ["SHARED"] }),
  product("twin-b", { legacy_id: "p444", skus: ["SHARED"] }),
]
const index = buildProductIndex(catalog)
const key = (handle = "", legacy_id = "", sku = "") => ({ handle, legacy_id, sku })

describe("matchProduct", () => {
  it("matches by handle first (case-insensitive)", () => {
    const result = matchProduct(key("Blue-Dream", "p222", "OG-1"), index)
    // handle wins, the others then conflict
    expect(result).toMatchObject({ status: "error", code: "identifier_conflict" })
    expect(matchProduct(key("Blue-Dream"), index)).toMatchObject({ status: "matched", by: "handle" })
  })

  it("falls back to legacy_id, then SKU", () => {
    expect(matchProduct(key("", "p222"), index)).toMatchObject({ status: "matched", by: "legacy_id" })
    expect(matchProduct(key("", "", "bd-2"), index)).toMatchObject({ status: "matched", by: "sku" })
  })

  it("falls back when the handle is unknown but notes it", () => {
    const result = matchProduct(key("old-handle", "p111"), index)
    expect(result).toMatchObject({ status: "matched", by: "legacy_id" })
    if (result.status === "matched") {
      expect(result.notes[0].code).toBe("identifier_not_found")
    }
  })

  it("accepts several SKUs of one product", () => {
    expect(matchProduct(key("blue-dream", "", "BD-2"), index)).toMatchObject({ status: "matched" })
  })

  it("treats a SKU shared by two products as ambiguous", () => {
    expect(matchProduct(key("", "", "SHARED"), index)).toMatchObject({
      status: "error",
      code: "ambiguous_match",
    })
  })

  it("flags identifiers that point to different products", () => {
    expect(matchProduct(key("blue-dream", "p222"), index)).toMatchObject({
      status: "error",
      code: "identifier_conflict",
    })
  })

  it("reports unmatched rows", () => {
    expect(matchProduct(key("nope", "zzz", "none"), index)).toMatchObject({ status: "unmatched" })
  })

  it("requires some identifier", () => {
    expect(matchProduct(key(), index)).toMatchObject({ status: "error", code: "no_identifier" })
  })

  it("ignores surrounding spaces", () => {
    expect(matchProduct(key("  og-kush "), index)).toMatchObject({ status: "matched" })
  })
})
