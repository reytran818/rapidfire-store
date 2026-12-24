import { redirect, notFound } from "next/navigation"
import { withClientFallback } from "../client-action"

it("uses only the fixed fallback for lost requests, even for errors with a status", async () => {
  const fallback = { ok: false, message: "Please try again." }
  const action = withClientFallback(async (_value: string): Promise<typeof fallback> => { throw Object.assign(new Error("private details"), { status: 400 }) }, fallback)
  await expect(action("test")).resolves.toBe(fallback)
})

it("preserves successful and returned failure contracts", async () => {
  const refusal = { ok: false, message: "Readable refusal" }
  await expect(withClientFallback(async () => refusal, { ok: false, message: "Fallback" })()).resolves.toBe(refusal)
})

it.each([redirect, notFound])("preserves Next control flow", async control => {
  await expect(withClientFallback(async (): Promise<null> => control("/us/account"), null)()).rejects.toHaveProperty("digest")
})
