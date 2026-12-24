import fs from "fs"
import path from "path"

const portal = path.join(__dirname, "..")

describe("signed-out account addresses", () => {
  it("the sign-in slot has a default, so a deep account address shows sign in instead of 404", () => {
    // Without @login/default.tsx Next has no match for /account/orders in the sign-in slot and answers 404.
    expect(fs.existsSync(path.join(portal, "@login", "default.tsx"))).toBe(true)
    const source = fs.readFileSync(path.join(portal, "@login", "default.tsx"), "utf8")
    expect(source).toMatch(/from "\.\/page"/)
    expect(source).not.toMatch(/notFound/)
  })

  it("every dashboard address exists behind the signed-in layout", () => {
    const dashboard = fs.readdirSync(path.join(portal, "@dashboard"), { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name).sort()
    expect(dashboard).toEqual(expect.arrayContaining(["addresses", "orders", "profile", "email-preferences"]))
    // None of them has a counterpart page in @login, so all rely on the default.
    for (const name of dashboard) {
      expect(fs.existsSync(path.join(portal, "@login", name))).toBe(false)
    }
  })
})
