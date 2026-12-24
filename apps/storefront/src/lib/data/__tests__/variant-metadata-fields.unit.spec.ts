import { readFileSync } from "fs"
import { join } from "path"

// Lane cards-popular-size-bolt (tech-debt 48). Medusa 2.21.2's store product route does not list `variants.metadata` in
// its allowed fields, so `+variants.metadata` (or `variants.metadata`) is silently dropped and every card, rail and
// product page put the popular bolt on the first size. Only the `*variants` relation (allowed through the route's
// default fields) returns it; the backend response middleware then cuts it to `denomination` and `popular`.
const SRC = join(__dirname, "..", "..", "..")
const FILES = [
  "lib/data/catalog.ts",
  "lib/data/product-detail.ts",
  "app/[countryCode]/(main)/products/[handle]/page.tsx",
]

describe("store product reads that need the popular size and the denomination", () => {
  it.each(FILES)("%s asks for *variants, never the dropped variants.metadata", (file) => {
    const source = readFileSync(join(SRC, file), "utf8")
    expect(source).not.toMatch(/[+,"\s]variants\.metadata/)
    expect(source).toMatch(/(^|[",\s])\*variants([",]|$)/m)
  })
})
