import { readFileSync } from "fs"
import { join } from "path"

const source = readFileSync(join(__dirname, "..", "index.tsx"), "utf8")

describe("OrdersPagination unavailable direction", () => {
  it("is not a faded control: no opacity, no aria-disabled span", () => {
    expect(source).not.toMatch(/opacity-/)
    expect(source).not.toMatch(/aria-disabled/)
  })

  it("is hidden from assistive tech and uses muted tokens", () => {
    const disabled = source.match(/const disabledClass =\s*"([^"]+)"/)
    expect(disabled?.[1]).toContain("text-fg-muted")
    expect(source.match(/aria-hidden="true"/g)?.length).toBe(2)
  })
})
