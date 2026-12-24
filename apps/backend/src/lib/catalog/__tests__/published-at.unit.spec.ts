import { PUBLISHED_AT_KEY, STAMP_SQL, backfillPatch, publishedAtPatch } from "../published-at"

const NOW = new Date("2026-10-17T12:00:00.000Z")

describe("publishedAtPatch", () => {
  it("stamps the first publish of a product that has no date yet", () => {
    expect(publishedAtPatch({ status: "published", metadata: { unit: "g" } }, NOW)).toEqual({
      [PUBLISHED_AT_KEY]: "2026-10-17T12:00:00.000Z",
    })
  })

  it("stamps a product with no metadata at all", () => {
    expect(publishedAtPatch({ status: "published", metadata: null }, NOW)).toEqual({
      published_at: "2026-10-17T12:00:00.000Z",
    })
  })

  it("keeps the first publish date when the product is published again", () => {
    expect(
      publishedAtPatch({ status: "published", metadata: { published_at: "2026-09-01T08:00:00.000Z" } }, NOW)
    ).toBeNull()
  })

  it("replaces a stored value that is not a date", () => {
    expect(publishedAtPatch({ status: "published", metadata: { published_at: "soon" } }, NOW)).toEqual({
      published_at: "2026-10-17T12:00:00.000Z",
    })
  })

  it("does not stamp drafts, proposed or rejected products", () => {
    for (const status of ["draft", "proposed", "rejected"]) {
      expect(publishedAtPatch({ status, metadata: {} }, NOW)).toBeNull()
    }
  })
})

describe("backfillPatch", () => {
  it("gives a product published long ago its creation date, not today", () => {
    expect(
      backfillPatch({ status: "published", created_at: "2026-02-01T00:00:00.000Z", metadata: { legacy_id: "x" } })
    ).toEqual({ legacy_id: "x", published_at: "2026-02-01T00:00:00.000Z" })
  })

  it("leaves a product that has its date, a draft, or no usable creation date", () => {
    expect(
      backfillPatch({ status: "published", created_at: "2026-02-01T00:00:00.000Z", metadata: { published_at: "2026-03-01T00:00:00.000Z" } })
    ).toBeNull()
    expect(backfillPatch({ status: "draft", created_at: "2026-02-01T00:00:00.000Z" })).toBeNull()
    expect(backfillPatch({ status: "published", created_at: "nope" })).toBeNull()
    expect(backfillPatch({ status: "published" })).toBeNull()
  })
})

describe("STAMP_SQL", () => {
  it("treats a non-object metadata as empty instead of raising on a scalar", () => {
    expect(STAMP_SQL).toContain("jsonb_typeof(metadata) = 'object'")
    expect(STAMP_SQL).not.toMatch(/coalesce\(metadata/)
  })
})
