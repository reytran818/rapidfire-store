import { notFound, redirect, unstable_rethrow } from "next/navigation"
import { runAction } from "../action-result"

// No mock of next/navigation: these are Next's own control-flow errors, so `unstable_rethrow` is exercised for real.
const caught = (fn: () => unknown): unknown => {
  try {
    fn()
  } catch (e) {
    return e
  }
  throw new Error("did not throw")
}

it("the real redirect() and notFound() errors pass through runAction untouched", async () => {
  const redirected = caught(() => redirect("/us/account"))
  await expect(runAction(async () => { throw redirected })).rejects.toBe(redirected)
  const missing = caught(() => notFound())
  await expect(runAction(async () => { throw missing })).rejects.toBe(missing)
})

it("a redirect() called inside the body still navigates", async () => {
  await expect(runAction(async () => redirect("/us/order/o1/confirmed"))).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") })
})

it("an ordinary error becomes a returned failure with the real unstable_rethrow", async () => {
  expect(() => unstable_rethrow(new Error("boom"))).not.toThrow()
  await expect(runAction(async () => { throw new Error("boom") })).resolves.toEqual({ ok: false, message: "Something went wrong. Please try again." })
})
