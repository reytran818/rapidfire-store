import fs from "node:fs"
import path from "node:path"
import { MEDUSA_CORE_PACKAGES, PINNED_MEDUSA_VERSION, UPGRADE_TOUCHPOINTS, describeTouchpoints } from "../medusa-upgrade-touchpoints"

const BACKEND_ROOT = path.resolve(__dirname, "..", "..", "..")
const REPO_ROOT = path.resolve(BACKEND_ROOT, "..", "..")

/** Reads the installed manifest from the nearest node_modules (workspace hoisting puts it at the repo root). */
function installedVersion(pkg: string): string {
  for (const base of [BACKEND_ROOT, REPO_ROOT]) {
    const manifest = path.join(base, "node_modules", pkg, "package.json")
    if (fs.existsSync(manifest)) return JSON.parse(fs.readFileSync(manifest, "utf8")).version
  }
  throw new Error(`${pkg} is not installed`)
}

describe("Medusa upgrade guard", () => {
  // When this fails after an upgrade, read docs/UPGRADING.md, re-check every touchpoint printed below,
  // then bump PINNED_MEDUSA_VERSION in src/lib/medusa-upgrade-touchpoints.ts.
  it.each(MEDUSA_CORE_PACKAGES)("%s is the version the store was verified against", (pkg) => {
    const installed = installedVersion(pkg)
    if (installed !== PINNED_MEDUSA_VERSION) {
      throw new Error(
        `${pkg} is ${installed}, the store was verified on ${PINNED_MEDUSA_VERSION}. Re-check these Medusa touchpoints ` +
          `(see docs/UPGRADING.md), then update PINNED_MEDUSA_VERSION:\n${describeTouchpoints()}`
      )
    }
  })

  it("the package.json pin matches the guarded version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(BACKEND_ROOT, "package.json"), "utf8"))
    expect(pkg.dependencies["@medusajs/medusa"]).toBe(PINNED_MEDUSA_VERSION)
  })

  it("every touchpoint names a file that exists", () => {
    const missing = UPGRADE_TOUCHPOINTS.flatMap((t) => t.files).filter((f) => !fs.existsSync(path.join(BACKEND_ROOT, f)))
    expect(missing).toEqual([])
  })

  it("docs/UPGRADING.md lists every touchpoint file", () => {
    const doc = fs.readFileSync(path.join(REPO_ROOT, "docs", "UPGRADING.md"), "utf8")
    const absent = UPGRADE_TOUCHPOINTS.flatMap((t) => t.files).filter((f) => !doc.includes(f))
    expect(absent).toEqual([])
  })

  it("the failure message carries the whole list", () => {
    const text = describeTouchpoints()
    for (const touchpoint of UPGRADE_TOUCHPOINTS) expect(text).toContain(touchpoint.title)
  })

  it("touchpoint ids are unique", () => {
    const ids = UPGRADE_TOUCHPOINTS.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
