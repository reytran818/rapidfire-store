import fs from "fs"
import os from "os"
import path from "path"
// eslint-disable-next-line @typescript-eslint/no-require-imports
const swc = require("@swc/core") as typeof import("@swc/core")

// Imports are read from the compiled output, so an import used only as a type (which the build drops) is not followed.
const compiled = (file: string, code: string) =>
  swc.transformSync(code, {
    filename: file,
    jsc: { parser: { syntax: "typescript", tsx: /x$/.test(file) }, target: "es2022", transform: { react: { runtime: "automatic" } } },
    module: { type: "es6" },
  }).code

// The shared jest setup replaces `server-only` with an empty module, so a unit test no longer notices server-only code
// that a client component pulls in (the production build does). This keeps that check: starting from every
// "use client" file, follow the static imports and fail when one reaches a module that imports `server-only`.
// A "use server" file is a boundary (a client may import its actions: Next sends a reference, not the code).

const SRC = path.resolve(__dirname, "../../..")
const EXT = [".ts", ".tsx", ".js", ".jsx"]

function resolveImport(from: string, spec: string, root: string): string | null {
  let base: string
  if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec)
  else if (spec.startsWith("@lib/")) base = path.join(root, "lib", spec.slice(5))
  else if (spec.startsWith("@modules/")) base = path.join(root, "modules", spec.slice(9))
  else return null
  for (const candidate of [...(EXT.includes(path.extname(base)) ? [base] : []), ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, "index" + e))]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

const directive = (code: string, name: string) =>
  new RegExp(`^\\s*(?:(?:\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)\\s*)*["']${name}["']`).test(code)

function importsOf(code: string): { spec: string; typeOnly: boolean }[] {
  const out: { spec: string; typeOnly: boolean }[] = []
  const re = /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^"'\n;]*?\sfrom\s+)?["']([^"']+)["']/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code))) out.push({ spec: m[3], typeOnly: Boolean(m[2]) })
  return out
}

export function serverOnlyReachedFromClient(root: string): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(full) }
      else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.(spec|test)\./.test(entry.name)) files.push(full)
    }
  }
  walk(root)
  const code = new Map(files.map((f) => [f, compiled(f, fs.readFileSync(f, "utf8"))]))
  const problems: string[] = []
  for (const start of files) {
    if (!directive(code.get(start)!, "use client")) continue
    const seen = new Set<string>()
    const visit = (file: string, chain: string[]) => {
      if (seen.has(file)) return
      seen.add(file)
      const text = code.get(file) ?? compiled(file, fs.readFileSync(file, "utf8"))
      if (file !== start && directive(text, "use server")) return
      for (const { spec, typeOnly } of importsOf(text)) {
        if (typeOnly) continue
        if (spec === "server-only") { problems.push([...chain, file].map((f) => path.relative(root, f)).join(" -> ")); continue }
        const next = resolveImport(file, spec, root)
        if (next) visit(next, [...chain, file])
      }
    }
    visit(start, [])
  }
  return problems
}

it("no client component reaches a module that imports server-only", () => {
  expect(serverOnlyReachedFromClient(SRC)).toEqual([])
})

it("catches a client component that reaches server-only code, directly or through another file, and stops at a use server file", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rf-server-only-"))
  try {
    const write = (name: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
      fs.writeFileSync(path.join(root, name), body)
    }
    write("lib/secret.ts", 'import "server-only"\nexport const secret = 1\n')
    write("lib/helper.ts", 'import { secret } from "./secret"\nexport const helper = secret\n')
    write("lib/action.ts", '"use server"\nimport "server-only"\nexport async function act() {}\n')
    write("modules/bad.tsx", '"use client"\nimport { helper } from "@lib/helper"\nexport default () => helper\n')
    write("modules/ok.tsx", '"use client"\nimport { act } from "@lib/action"\nexport default () => act\n')
    expect(serverOnlyReachedFromClient(root)).toEqual([path.join("modules", "bad.tsx") + " -> " + path.join("lib", "helper.ts") + " -> " + path.join("lib", "secret.ts")])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it("the real server-only package still throws when it is not replaced", () => {
  expect(() => jest.requireActual("server-only")).toThrow(/Client Component/)
})
