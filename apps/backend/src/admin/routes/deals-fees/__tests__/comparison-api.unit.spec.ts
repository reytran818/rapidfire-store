import { COMPARISON_NOT_ALLOWED, getComparison } from "../deals-fees-api"

const reply = (status: number, body: unknown) =>
  jest.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body })

afterEach(() => { delete (global as { fetch?: unknown }).fetch })

it.each([401, 403])("says plainly that the role may not see the setting (%s)", async status => {
  global.fetch = reply(status, { message: "Forbidden: internal text" }) as never
  await expect(getComparison()).rejects.toThrow(COMPARISON_NOT_ALLOWED)
})

it("returns the saved setting and keeps other failures' own message", async () => {
  global.fetch = reply(200, { enabled: true, minimum_cents: 100 }) as never
  await expect(getComparison()).resolves.toEqual({ enabled: true, minimum_cents: 100 })
  global.fetch = reply(500, { message: "Try again" }) as never
  await expect(getComparison()).rejects.toThrow("Try again")
})
