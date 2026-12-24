import { readFileSync } from "fs"
import { join } from "path"
import { brandEntriesOf, brandKey, brandSlugsOf } from "../brand-slugs"

describe("brandSlugsOf", () => {
  it("lowercases like the search index so the brand page and the unknown-address gate agree", () => {
    expect(brandSlugsOf(["Raw-Garden", " stiiizy "])).toEqual(["raw-garden", "stiiizy"])
  })
  it("drops empty values, duplicates and slugs the gate would answer 404 for", () => {
    expect(brandSlugsOf(["", null, "a_b", "x.y", "ok", "OK"])).toEqual(["ok"])
  })
  it("brandKey folds a metadata slug the same way", () => {
    expect(brandKey("Raw-Garden")).toBe("raw-garden")
    expect(brandKey(" ")).toBeNull()
  })
  it("every produced slug is accepted by the backend slug shape", () => {
    for (const s of brandSlugsOf(["Abc-1", "9x", "-bad", "a".repeat(101)])) expect(s).toMatch(/^[a-z0-9][a-z0-9-]{0,99}$/)
  })
})

describe("brandEntriesOf (per-category metadata brands)", () => {
  it("folds slugs, keeps names, drops unservable and duplicate entries", () => {
    expect(brandEntriesOf([{ slug: "Raw-Garden", name: "Raw Garden" }, { slug: "raw-garden", name: "dup" }, { slug: "a_b", name: "Bad" }])).toEqual([{ slug: "raw-garden", name: "Raw Garden" }])
  })
})

describe("slug shape is the same in the backend", () => {
  const backend = join(process.cwd(), "..", "backend", "src", "lib")
  for (const file of ["storefront-revalidation/brand-slug.ts", "search/brand-exists.ts"]) {
    it(file, () => {
      expect(readFileSync(join(backend, file), "utf8")).toContain("[a-z0-9][a-z0-9-]{0,99}")
    })
  }
})
