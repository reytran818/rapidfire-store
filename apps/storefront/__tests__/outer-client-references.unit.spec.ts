import fs from "node:fs"
import path from "node:path"

// Next merges the client reference manifests of every entry whose route segments (route groups
// removed) are ancestors of a page: the root layout and not-found, each route group's layout and
// not-found, and the home page. For a client module several of them import, the last one merged
// decides which chunks every page loads for it, and the merge order changes between builds. So the
// checkout and bare layouts and the not-found pages beside them import their link through a
// separate client module, and never import the shared link or ActionButton (which imports it).
// The server components the (main) layout renders (nav, footer) use a third reference
// (localized-client-link/shell), because the home page and the (main) not-found keep the shared
// link: sharing it made store load the home page's chunks for the layout's link.
const SRC = path.join(__dirname, "../src")
const OUTER_ENTRIES = [
  "app/not-found.tsx",
  "app/[countryCode]/(checkout)/layout.tsx",
  "app/[countryCode]/(checkout)/not-found.tsx",
  "app/[countryCode]/(bare)/layout.tsx",
]
const read = (file: string) => fs.readFileSync(path.join(SRC, file), "utf8")
const imports = (source: string) => Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (match) => match[1])

it("gives the outer layouts and not-found pages their own client reference of the link", () => {
  const outer = read("modules/common/components/localized-client-link/outer.tsx")
  expect(outer.trimStart().startsWith('"use client"')).toBe(true)
  expect(outer).toMatch(/export \{ default \} from "\.\/index"/)
  for (const file of OUTER_ENTRIES) {
    const source = read(file)
    const used = imports(source)
    expect([file, used.filter((m) => m === "@modules/common/components/localized-client-link" || m === "@modules/design/components/action-button")]).toEqual([file, []])
    // Logo defaults to the shared link: an outer layout must hand it the separate one.
    if (used.includes("@modules/layout/components/logo")) expect([file, /<Logo\b[^>]*\blink=\{LocalizedClientLink\}/.test(source)]).toEqual([file, true])
    if (/LocalizedClientLink/.test(source)) expect(used).toContain("@modules/common/components/localized-client-link/outer")
  }
})

it("lets Logo render either link without importing one", () => {
  const logo = read("modules/layout/components/logo/index.tsx")
  expect(logo).toMatch(/^import type LocalizedClientLink from "@modules\/common\/components\/localized-client-link"$/m)
  expect(imports(logo.replace(/^import type .*$/gm, ""))).toEqual([])
})

it("keeps the classes ActionButton renders importable without its client link", () => {
  const classes = read("modules/design/components/action-button-classes.ts")
  expect(imports(classes)).toEqual(["clsx"])
  expect(read("modules/design/components/action-button.tsx")).toMatch(/export \{ actionButtonClasses \}/)
})

const EXTENSIONS = [".tsx", ".ts", "/index.tsx", "/index.ts"]
const resolveImport = (from: string, request: string): string | null => {
  const base = request.startsWith("@modules/") ? path.join(SRC, "modules", request.slice(9))
    : request.startsWith("@lib/") ? path.join(SRC, "lib", request.slice(5))
    : request.startsWith(".") ? path.resolve(path.dirname(from), request)
    : null
  if (!base) return null
  for (const ext of ["", ...EXTENSIONS]) if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext
  return null
}
const isClient = (file: string) => /^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(fs.readFileSync(file, "utf8"))

/** Client modules the server components of an entry hand to React: the entry's client references. */
const clientReferencesOf = (entry: string) => {
  const references = new Set<string>()
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = fs.readFileSync(file, "utf8").replace(/^import type .*$/gm, "")
    const requests = [...imports(source), ...Array.from(source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g), (m) => m[1])]
    for (const request of requests) {
      const target = resolveImport(file, request)
      if (!target || !/\.[jt]sx?$/.test(target)) continue
      if (isClient(target)) references.add(path.relative(SRC, target))
      else visit(target)
    }
  }
  visit(path.join(SRC, entry))
  return references
}

// Entries every (main) page renders (its layout and boundaries): they may share references.
const MAIN_CHAIN = ["app/[countryCode]/(main)/layout.tsx", "app/[countryCode]/(main)/not-found.tsx", "app/[countryCode]/(main)/loading.tsx"]

it("gives the (main) layout and its boundaries their own client reference of the link", () => {
  const shell = read("modules/common/components/localized-client-link/shell.tsx")
  expect(shell.trimStart().startsWith('"use client"')).toBe(true)
  expect(shell).toMatch(/export \{ default \} from "\.\/index"/)
  expect(clientReferencesOf(MAIN_CHAIN[0])).toContain("modules/common/components/localized-client-link/shell.tsx")
  for (const entry of MAIN_CHAIN) {
    // The home page references ./index; the entries every (main) page renders must never share it.
    expect([entry, Array.from(clientReferencesOf(entry)).filter((file) => /localized-client-link\/(index|outer)\.tsx$/.test(file))]).toEqual([entry, []])
  }
  expect(clientReferencesOf("app/[countryCode]/(main)/page.tsx")).not.toContain("modules/common/components/localized-client-link/shell.tsx")
})

it("shares no client reference between the entries every (main) page renders and the other root-level entries", () => {
  const chain = new Set(MAIN_CHAIN.flatMap((entry) => Array.from(clientReferencesOf(entry))))
  for (const entry of ["app/[countryCode]/(main)/page.tsx", ...OUTER_ENTRIES, "app/layout.tsx"]) {
    expect([entry, Array.from(clientReferencesOf(entry)).filter((file) => chain.has(file))]).toEqual([entry, []])
  }
})
