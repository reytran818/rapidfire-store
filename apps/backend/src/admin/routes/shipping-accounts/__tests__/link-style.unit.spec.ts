import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SHIPPING_LINK, SHIPPING_TARGET_LINK } from "../../../lib/shipping-accounts-api"

// Browser proof (lane shipping-admin-shots-2) found three feature accessibility failures: links at the light
// interactive blue (3.67:1 on white), links inside text told apart by colour only, and adjacent order links smaller
// than 24 px. Every feature link uses the shared classes; the search action is not the dark primary button whose
// hover colour measured 4.16:1.
const admin = join(__dirname, "..", "..", "..")
const files = [
  "routes/shipping-accounts/page.tsx",
  "routes/shipping-accounts/[id]/page.tsx",
  "components/shipping-accounts/parts.tsx",
  "widgets/customer-shipping-accounts.tsx",
  "widgets/order-shipping-account.tsx",
]

describe("shipping accounts admin links", () => {
  it("use the darker interactive token, an underline and a hover change that is not colour alone", () => {
    expect(SHIPPING_LINK).toContain("text-ui-fg-interactive-hover")
    expect(SHIPPING_LINK).not.toMatch(/(^|\s)text-ui-fg-interactive(\s|$)/)
    expect(SHIPPING_LINK).toMatch(/(^|\s)underline(\s|$)/)
  })

  it("gives adjacent link targets at least 24 by 24 px", () => {
    expect(SHIPPING_TARGET_LINK).toContain(SHIPPING_LINK)
    expect(SHIPPING_TARGET_LINK).toMatch(/min-h-6/)
    expect(SHIPPING_TARGET_LINK).toMatch(/min-w-6/)
  })

  it.each(files)("%s styles every link with the shared classes", (file) => {
    const source = readFileSync(join(admin, file), "utf8")
    expect(source).not.toMatch(/className="[^"]*text-ui-fg-interactive[^"]*"/)
    const links = source.match(/<Link\b[^>]*>/g) ?? []
    for (const tag of links) expect(tag).toMatch(/className=\{(`\$\{)?SHIPPING_(TARGET_)?LINK/)
  })

  it.each(files)("%s renders no dark primary button (its dark hover measured 4.16:1)", (file) => {
    const source = readFileSync(join(admin, file), "utf8")
    for (const tag of source.match(/<Button\b[^>]*>/g) ?? []) expect(tag).toMatch(/variant="(secondary|transparent|danger)"/)
  })

  it("renders the account select placeholder in the subtle text colour (the muted default measured 2.72:1 in dark)", () => {
    const source = readFileSync(join(admin, "components/shipping-accounts/parts.tsx"), "utf8")
    expect(source).not.toMatch(/<Select\.Value placeholder="/)
    expect(source).toMatch(/<Select\.Value placeholder=\{<span className="text-ui-fg-subtle">/)
  })

  it.each(files)("%s sets no feature text in the muted token (2.6 to 3.0:1 on the dark admin)", (file) => {
    const source = readFileSync(join(admin, file), "utf8")
    expect(source).not.toMatch(/(^|[\s"'`])text-ui-fg-muted(?=[\s"'`])/)
  })

  it.each(files)("%s renders every input and textarea placeholder in the subtle token", (file) => {
    const source = readFileSync(join(admin, file), "utf8")
    for (const tag of source.match(/<(Input|Textarea)\b[^>]*\bplaceholder=[^>]*>/g) ?? []) expect(tag).toMatch(/className="[^"]*placeholder-ui-fg-subtle/)
  })

  it("does not render the search action as the dark primary button", () => {
    const source = readFileSync(join(admin, "routes/shipping-accounts/page.tsx"), "utf8")
    expect(source).toMatch(/<Button[^>]*variant="secondary"[^>]*type="submit"|<Button[^>]*type="submit"[^>]*variant="secondary"/)
  })
})
