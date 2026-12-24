import { brandExists, normalizeBrandSlug } from "../brand-exists"

const db = (rows: unknown[]) => {
  const raw = jest.fn(async () => ({ rows }))
  return { raw, db: { raw } as any }
}

describe("brandExists", () => {
  it("is true only when a row carries the slug", async () => {
    expect(await brandExists(db([{ ok: 1 }]).db, "raw-garden", ["sc_1"])).toBe(true)
    expect(await brandExists(db([]).db, "zzz-nope", ["sc_1"])).toBe(false)
  })

  it("never queries for a malformed slug", async () => {
    const d = db([{ ok: 1 }])
    for (const bad of [undefined, "", "a b", "../x", "X;drop", 5, "-x"]) expect(await brandExists(d.db, bad)).toBe(false)
    expect(d.raw).not.toHaveBeenCalled()
  })

  it("scopes to the sales channels and binds the slug (no string building)", async () => {
    const d = db([])
    await brandExists(d.db, "raw-garden", ["sc_1"])
    const [sql, bindings] = d.raw.mock.calls[0] as unknown as [string, string[]]
    expect(sql).toContain("sales_channel_ids && ?::text[]")
    expect(sql).not.toContain("raw-garden")
    expect(bindings[0]).toBe('{"raw-garden"}')
  })

  it("takes the first of a repeated parameter and keeps the slug exactly as typed", () => {
    expect(normalizeBrandSlug(["old-pal", "x"])).toBe("old-pal")
  })

  it("treats a case variant or padded slug as no brand (the page matches exactly; no stored 200 per permutation)", async () => {
    const d = db([{ ok: 1 }])
    for (const v of ["RAW-GARDEN", "Raw-Garden", " raw-garden", "raw-garden "]) {
      expect(normalizeBrandSlug(v)).toBeNull()
      expect(await brandExists(d.db, v)).toBe(false)
    }
    expect(d.raw).not.toHaveBeenCalled()
  })
})
