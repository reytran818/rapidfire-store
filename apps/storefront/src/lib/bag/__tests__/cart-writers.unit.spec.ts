import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

// These endpoints write a cart, even when their names sound like reads or attribution.
const writers: Record<string, string[]> = {
  "@lib/data/cart": ["setBagQuantity", "addToCart", "updateLineItem", "deleteLineItem", "applyPromotions", "setPaymentMethodPricing", "saveCheckout", "submitCheckout", "checkMainStoreOrder", "placeOrder"],
  "@lib/data/deals": ["addBundleToBag", "removeBundleFromBag"],
  "@lib/data/delivery": ["selectDeliveryWindow"],
  "@lib/data/loyalty": ["applyCartStoreCredit", "removeCartStoreCredit", "getCartStoreCredit"],
  "@lib/data/personalization": ["reorderAction"],
  "@lib/data/customer": ["transferCart"],
  "@lib/data/affiliate": ["syncCartReferral", "applyReferralCode"],
}
const files = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const target = path.join(directory, entry.name)
  if (entry.name === "__tests__") return []
  return entry.isDirectory() ? files(target) : /\.[jt]sx?$/.test(entry.name) ? [target] : []
})

const src = path.resolve(__dirname, "../..", "..")
/** Comments may stand before it. */
const USE_CLIENT = /^(?:\s|\/\/.*\n|\/\*[\s\S]*?\*\/)*["']use client["']/

it("knows the writers by the names they have", () => {
  for (const [module, names] of Object.entries(writers)) {
    const source = fs.readFileSync(path.join(src, `${module.replace("@lib/", "lib/")}.ts`), "utf8")
    for (const name of names) expect(source).toMatch(new RegExp(`^export (async function|const) ${name}\\b`, "m"))
  }
})

it("routes every client cart writer through the shared settlement guard", () => {
  const bypasses: string[] = []
  for (const file of files(src)) {
    if (/\/lib\/bag\/(actions|queue|reorder|bundles)\.ts$/.test(file)) continue
    const source = fs.readFileSync(file, "utf8")
    if (!USE_CLIENT.test(source)) continue
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    for (const statement of ast.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const names = writers[statement.moduleSpecifier.text]
      const bindings = statement.importClause?.namedBindings
      if (!names || !bindings) continue
      if (ts.isNamespaceImport(bindings)) { bypasses.push(path.relative(src, file)); continue }
      for (const item of bindings.elements) {
        const imported = (item.propertyName ?? item.name).text
        if (!item.isTypeOnly && names.includes(imported)) bypasses.push(`${path.relative(src, file)}: ${imported}`)
      }
    }
  }
  expect(bypasses).toEqual([])
})
