import { messageOf, runAction, ShopperMessage } from "../action-result"

const redirectError = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/us;307;" })

jest.mock("next/navigation", () => ({
  unstable_rethrow: (error: unknown) => {
    if ((error as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw error
  },
}))

it("returns the data of a successful body", async () => {
  await expect(runAction(async () => 7)).resolves.toEqual({ ok: true, data: 7 })
})

it("turns a thrown error into a readable message", async () => {
  await expect(runAction(async () => { throw new ShopperMessage("Error: Code is invalid.") })).resolves.toEqual({
    ok: false,
    message: "Code is invalid.",
  })
})

it("uses the fallback for an empty error", async () => {
  await expect(runAction(async () => { throw new Error("") }, "Try later")).resolves.toEqual({ ok: false, message: "Try later" })
  expect(messageOf(undefined)).toMatch(/try again/)
})

it("rethrows redirects so navigation still works", async () => {
  await expect(runAction(async () => { throw redirectError })).rejects.toBe(redirectError)
})

describe("what the shopper is allowed to read", () => {
  const fetchError = (status: number, message: string) => Object.assign(new Error(message), { status })
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const medusaError = require("../medusa-error").default as (e: unknown) => never
  const thrownBy = (e: unknown) => {
    try { medusaError(e) } catch (x) { return x }
    return null
  }

  it("retains a tagged refusal, even through the SDK adapter", () => {
    const refusal = Object.assign(new ShopperMessage("Code is invalid"), { status: 422 })
    expect(messageOf(thrownBy(refusal))).toBe("Code is invalid")
    expect(messageOf(fetchError(422, "Code is invalid"), "Retry")).toBe("Retry")
  })

  it("uses the fallback for a 5xx, a lost connection and internal errors", () => {
    expect(messageOf(thrownBy(fetchError(502, "bad gateway")), "Try later")).toBe("Try later")
    expect(messageOf(thrownBy({ request: { path: "/x" } }), "Try later")).toBe("Try later")
    expect(messageOf(thrownBy({ message: "socket hang up" }), "Try later")).toBe("Try later")
    expect(messageOf(new Error("Region not found for country code: us"), "Try later")).toBe("Try later")
    expect(messageOf(new Error("Error retrieving or creating cart"), "Try later")).toBe("Try later")
  })
})

it.each([400, 403, 422, 500])("neither an SDK status nor an HTTP body authorizes shopper copy (%i)", (status) => {
  const error = Object.assign(new Error("private statement"), { status })
  expect(messageOf(error, "Retry")).toBe("Retry")
  for (const raw of [error, { response: { status, data: { message: error.message } } }]) {
    try {
      jest.requireActual("../medusa-error").default(raw)
    } catch (err) {
      expect(messageOf(err, "Retry")).toBe("Retry")
      expect(err).toHaveProperty("status", status)
    }
  }
})
