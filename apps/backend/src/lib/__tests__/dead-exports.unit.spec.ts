import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * Guard for the dead-export policy (docs/tech-debt.md). An export whose name is mentioned nowhere else in the
 * repo (no import, no use in its own file, no mention in code or docs) is dead and gets deleted. An export that
 * is used inside its own file stays exported on purpose, so only a name that occurs exactly once counts here.
 * Migrations and Medusa's framework-discovered names are exempt. RF_DEAD_EXPORTS_ROOT points the real-repo check
 * at another checkout (used to prove the check fails before a removal). Only files git tracks are judged, so local
 * untracked helpers (for example scripts kept out through .git/info/exclude) cannot fail the check on one machine
 * while it passes on a clean checkout; where git cannot list the files the whole folder is walked as before.
 */

const BACKEND_ROOT = path.resolve(__dirname, "..", "..", "..")
const REPO_ROOT = process.env.RF_DEAD_EXPORTS_ROOT ?? path.resolve(BACKEND_ROOT, "..", "..")

const SCANNED_DIRS = ["apps", "docs", "tools"]
const TEXT_FILE = /\.(ts|tsx|js|cjs|mjs|jsx|json|md|mdx|css|html|sql|yml|yaml|sh|conf|template|example|txt)$/
const CODE_FILE = /\.(ts|tsx|js|cjs|mjs|jsx)$/
const SKIPPED_DIRS = new Set(["node_modules", ".medusa", "dist", "build", "out", "coverage", ".turbo", ".git"])
// Names Medusa, Next.js or the storefront read by name from a file, so they are never dead.
const FRAMEWORK_NAMES = new Set([
  "AUTHENTICATE",
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "config",
  "metadata",
  "generateMetadata",
  "generateStaticParams",
  "generateViewport",
  "viewport",
  "dynamic",
  "revalidate",
  "runtime",
  "preferredRegion",
  "maxDuration",
  "fetchCache",
  "middleware",
  "middlewares",
  "loader",
  "action",
  "alt",
  "size",
  "contentType",
  "sitemap",
  "robots",
])
const IDENTIFIER = /(?<![\w$])[A-Za-z_$][\w$]*/g
const DECLARATION = /export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g

function* textFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".next") || SKIPPED_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* textFiles(full)
    else if (TEXT_FILE.test(entry.name) && !entry.name.endsWith("dead-exports.unit.spec.ts")) yield full
  }
}

function isScanned(relative: string): boolean {
  const parts = relative.split("/")
  const name = parts[parts.length - 1]
  if (!TEXT_FILE.test(name) || name.endsWith("dead-exports.unit.spec.ts")) return false
  if (parts.length === 1) return true
  if (!SCANNED_DIRS.includes(parts[0])) return false
  return parts.slice(1).every((part) => !part.startsWith(".next") && !SKIPPED_DIRS.has(part))
}

/**
 * Paths (relative, "/"-separated) of the files git tracks under root, or null when git cannot list them (no git,
 * not a repository, or nothing tracked under root, as in an exported copy that sits inside another repository).
 */
function trackedFiles(root: string): string[] | null {
  try {
    const out = execFileSync("git", ["-C", root, "ls-files", "-z", "--full-name", "--", "."], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    })
    const prefix = execFileSync("git", ["-C", root, "rev-parse", "--show-prefix"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    const files = out
      .split("\0")
      .filter(Boolean)
      .filter((file) => file.startsWith(prefix))
      .map((file) => file.slice(prefix.length))
    return files.length ? files : null
  } catch {
    return null
  }
}

/** Every scanned text file on disk under root (the fallback when git is unavailable). */
function walkedFiles(root: string): string[] {
  const paths: string[] = []
  for (const dir of SCANNED_DIRS) if (fs.existsSync(path.join(root, dir))) paths.push(...textFiles(path.join(root, dir)))
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && TEXT_FILE.test(entry.name)) paths.push(path.join(root, entry.name))
  }
  return paths.map((file) => path.relative(root, file).split(path.sep).join("/"))
}

/** Every scanned text file of the repo, keyed by its path relative to the repo root. */
function readRepo(root: string, listTracked: (root: string) => string[] | null = trackedFiles): Map<string, string> {
  const tracked = listTracked(root)
  const relative = tracked
    ? tracked.filter((file) => isScanned(file) && fs.existsSync(path.join(root, file)))
    : walkedFiles(root)
  return new Map(relative.map((file) => [file, fs.readFileSync(path.join(root, file), "utf8")]))
}

/** "file: name" for every export whose name occurs only in its own declaration. */
export function findDeadExports(sources: Map<string, string>): string[] {
  const counts = new Map<string, number>()
  for (const text of sources.values()) {
    for (const match of Array.from(text.matchAll(IDENTIFIER))) counts.set(match[0], (counts.get(match[0]) ?? 0) + 1)
  }
  const dead: string[] = []
  for (const [file, text] of sources) {
    if (!CODE_FILE.test(file) || file.includes("/migrations/")) continue
    for (const match of Array.from(text.matchAll(DECLARATION))) {
      const name = match[1]
      if (!FRAMEWORK_NAMES.has(name) && (counts.get(name) ?? 0) <= 1) dead.push(`${file}: ${name}`)
    }
  }
  return dead
}

describe("dead exports", () => {
  it("flags an export that nothing mentions", () => {
    const sources = new Map([["lib/a.ts", "export const lonelyValue = 1\n"]])
    expect(findDeadExports(sources)).toEqual(["lib/a.ts: lonelyValue"])
  })

  it("keeps an export that another file imports", () => {
    const sources = new Map([
      ["lib/a.ts", "export const usedValue = 1\n"],
      ["lib/b.ts", 'import { usedValue } from "./a"\nconsole.log(usedValue)\n'],
    ])
    expect(findDeadExports(sources)).toEqual([])
  })

  it("keeps an export used inside its own file", () => {
    const sources = new Map([["lib/a.ts", "export type LocalShape = { id: string }\nconst keep: LocalShape = { id: \"x\" }\n"]])
    expect(findDeadExports(sources)).toEqual([])
  })

  it("exempts migrations and framework-named exports", () => {
    const sources = new Map([
      ["modules/x/migrations/Migration20261017000000.ts", "export class Migration20261017000000 {}\n"],
      ["api/store/x/route.ts", "export const AUTHENTICATE = false\n"],
    ])
    expect(findDeadExports(sources)).toEqual([])
  })

  describe("which files are judged", () => {
    let root: string
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"] })

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "rf-dead-exports-"))
      fs.mkdirSync(path.join(root, "tools"))
      fs.writeFileSync(path.join(root, "tools", "tracked.mjs"), "export const trackedLonely = 1\n")
      fs.writeFileSync(path.join(root, "tools", "local-probe.mjs"), "export const untrackedLonely = 1\n")
      git("init", "-q")
      git("add", "tools/tracked.mjs")
    })

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

    it("judges tracked files and ignores untracked ones", () => {
      expect(findDeadExports(readRepo(root))).toEqual(["tools/tracked.mjs: trackedLonely"])
    })

    it("walks the whole folder when the root is not a git repository", () => {
      fs.rmSync(path.join(root, ".git"), { recursive: true, force: true })
      expect(findDeadExports(readRepo(root)).sort()).toEqual([
        "tools/local-probe.mjs: untrackedLonely",
        "tools/tracked.mjs: trackedLonely",
      ])
    })

    it("walks the whole folder when git cannot list the files", () => {
      expect(findDeadExports(readRepo(root, () => null)).sort()).toEqual([
        "tools/local-probe.mjs: untrackedLonely",
        "tools/tracked.mjs: trackedLonely",
      ])
    })
  })

  it("the repo has no dead exports", () => {
    expect(findDeadExports(readRepo(REPO_ROOT))).toEqual([])
  })
})
