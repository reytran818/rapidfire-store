import fs from "node:fs"
import path from "node:path"

// Medusa's module test runner creates indexes without the schema prefix when a custom `schema` is passed, so the
// spec fails in setup (TableNotFoundException). Module specs must use the default schema of their own database.
const dir = path.resolve(__dirname, "../../../../integration-tests/modules")
const specs = fs.readdirSync(dir).filter((f) => f.endsWith(".spec.ts"))

describe("module integration specs setup", () => {
  it("finds the module specs", () => {
    expect(specs.length).toBeGreaterThanOrEqual(3)
  })
  it.each(specs)("%s uses no custom schema and a database of its own", (file) => {
    const code = fs.readFileSync(path.join(dir, file), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")
    expect(code).not.toMatch(/^\s*schema\s*:/m)
    expect(code).toMatch(/dbName:\s*`\$\{process\.env\.DB_TEMP_NAME\}_\w+`/)
  })
})
