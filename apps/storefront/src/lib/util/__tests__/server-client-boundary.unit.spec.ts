import fs from "fs"
import path from "path"
import ts from "typescript"

/**
 * A server file that calls a plain function of a "use client" file builds, passes the type check and every test with a mock in it,
 * and then fails on the first request ("Attempted to call ... from the server"). Next can only draw such a file's components.
 */
const root = path.resolve(__dirname, "../../..")
const read = new Map<string, ts.SourceFile>()
const parse = (file: string) => {
  if (!read.has(file)) read.set(file, ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))
  return read.get(file)!
}
const isClient = (file: string) => {
  const [first] = parse(file).statements
  return !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client"
}
const resolve = (from: string, name: string) => {
  const base = name.startsWith("@lib/") || name.startsWith("@modules/") ? path.join(root, name.slice(1)) : name.startsWith(".") ? path.resolve(path.dirname(from), name) : null
  return base && [".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((file) => fs.existsSync(file))
}
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.name === "__tests__" ? [] : entry.isDirectory() ? files(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : [])

it("no server file imports a function from a file that only the browser may run", () => {
  const open = files(path.join(root, "app"))
  const server = new Set<string>()
  const wrong: string[] = []
  for (let file = open.pop(); file; file = open.pop()) {
    if (server.has(file) || isClient(file)) continue
    server.add(file)
    for (const node of parse(file).statements) {
      if (!ts.isImportDeclaration(node) || node.importClause?.isTypeOnly || !ts.isStringLiteral(node.moduleSpecifier)) continue
      const target = resolve(file, node.moduleSpecifier.text)
      if (!target) continue
      if (!isClient(target)) { open.push(target); continue }
      const names = node.importClause?.namedBindings
      if (!names || !ts.isNamedImports(names)) continue
      // A component starts with a capital letter. A constant would arrive as a reference too, never as its value.
      for (const one of names.elements) {
        const name = (one.propertyName ?? one.name).text
        if (!one.isTypeOnly && /^[a-z]/.test(name)) wrong.push(`${path.relative(root, file)} -> ${name}`)
      }
    }
  }
  expect(server.size).toBeGreaterThan(200)
  expect(wrong).toEqual([])
})
