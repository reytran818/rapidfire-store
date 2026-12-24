import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(__dirname, "../../../../../..")
it("documents default silent corrections and explicit resend together", () => {
  const memory = readFileSync(resolve(root, "CLAUDE.md"), "utf8")
  const section = memory.split("**Tracking correction**:")[1]?.split("The tracking GET")[0]
  expect(section).toContain("by default")
  expect(section).toContain("resend_email: true")
  expect(section).not.toContain("never re-send")
})
it("keeps payment and shipping question ids unique while preserving the stock ids", () => {
  const memory = readFileSync(resolve(root, "docs/owner-decisions.md"), "utf8")
  const ids = [...memory.matchAll(/^(PS\d+)\. /gm)].map((match) => match[1])
  expect(new Set(ids).size).toBe(ids.length)
  expect(memory).toContain('PS1. **A customer has paid')
  expect(memory).toContain('PS2. **Are stock holds wanted')
  expect(memory).toContain('PS6. **When is a paid order')
  expect(memory).toContain('PS7. **Must a tracking number')
})
