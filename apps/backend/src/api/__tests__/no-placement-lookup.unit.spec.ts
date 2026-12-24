import { existsSync, readFileSync } from "fs"
import { join } from "path"

// Owner decision 67: after a lost Place order answer the shopper retries the SAME cart; there is no store route that
// reports whether a cart became an order, and no recovery marker. This fails if one comes back.
describe("no placement lookup", () => {
  const api = join(__dirname, "..")
  it("has no store route for placement lookup", () => {
    expect(existsSync(join(api, "store", "carts", "[id]", "placement"))).toBe(false)
    expect(existsSync(join(api, "..", "lib", "cart-placement"))).toBe(false)
  })
  it("registers no placement middleware", () => {
    const source = readFileSync(join(api, "middlewares.ts"), "utf8")
    expect(source).not.toMatch(/placement/i)
  })
})
