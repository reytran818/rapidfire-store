import { afterShellFailure, bagHintPresent, expiredHintCookies, NO_FAILURES } from "../shell-failure"
import fs from "node:fs"
import path from "node:path"

describe("a failed shell read and the local bag copy", () => {
  it("keeps the copy for the first failure of a freshly opened page (offline start)", () => {
    expect(afterShellFailure(NO_FAILURES, true, true).unverified).toBe(false)
  })

  it("hides the copy when a later read fails (refresh or session page change)", () => {
    expect(afterShellFailure(NO_FAILURES, false, true).unverified).toBe(true)
  })

  it("hides the copy on a second failure in a row, even on the first page", () => {
    const first = afterShellFailure(NO_FAILURES, true, true)
    expect(afterShellFailure(first.next, true, true).unverified).toBe(true)
  })

  it("hides the copy on the first failure when neither hint cookie is left (cookies cleared, signed out elsewhere)", () => {
    expect(afterShellFailure(NO_FAILURES, true, false).unverified).toBe(true)
  })

  it("reads the hints: the signed-in hint or the bag hint keeps the copy, nothing else does", () => {
    expect(bagHintPresent("rf_si=1")).toBe(true)
    expect(bagHintPresent("a=b; rf_bag=1; c=d")).toBe(true)
    expect(bagHintPresent("a=b; rf_age_ok=1; _medusa_cart_id=x")).toBe(false)
    expect(bagHintPresent("xrf_si=1; rf_bag=0")).toBe(false)
    expect(bagHintPresent("")).toBe(false)
  })

  it("writes the bag hint from the shell answer and reads the cookie on a failure", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "shell-context.tsx"), "utf8")
    expect(src).toContain("writeHint(data.signedIn, data.cart !== null)")
    expect(src).toContain("afterShellFailure(failureRef.current, first, bagHintPresent(document.cookie))")
  })

  it("is wired: the provider reports it and the bag drops its restored copy", () => {
    const dir = path.join(__dirname, "..")
    expect(fs.readFileSync(path.join(dir, "shell-context.tsx"), "utf8")).toContain("afterShellFailure(failureRef.current, first, bagHintPresent(document.cookie))")
    expect(fs.readFileSync(path.join(dir, "shell-bag.tsx"), "utf8")).toContain("unverified={shell.unverified}")
    expect(fs.readFileSync(path.join(dir, "bag-context.tsx"), "utf8")).toMatch(/if \(unverified && !ready\) setRestored\(null\)/)
  })

  it("expires both hints on sign-out, so a failed shell read afterwards cannot keep the copy", () => {
    const cookies = expiredHintCookies(true)
    expect(cookies.some((c) => c.startsWith("rf_si=;") && c.includes("Max-Age=0") && c.includes("Secure"))).toBe(true)
    expect(cookies.some((c) => c.startsWith("rf_bag=;") && c.includes("Max-Age=0"))).toBe(true)
    expect(expiredHintCookies(false).join(";")).not.toContain("Secure")
    const nav = fs.readFileSync(path.join(__dirname, "..", "..", "..", "modules/account/components/account-nav/index.tsx"), "utf8")
    expect(nav).toMatch(/clearBagSnapshot\(\)\s+clearShellHints\(\)\s+await signout/)
  })
})
