import { passwordProblem, passwordPolicyRoutes } from "../password-policy"

const express = require("express")

describe("passwordProblem", () => {
  it.each([
    ["abc", "Use at least 8 characters."],
    ["1234567", "Use at least 8 characters."],
    ["", "Use at least 8 characters."],
    ["x".repeat(129), "Use at most 128 characters."],
    ["         ", "Use a password that is not just spaces."],
    ["\t\n \t\n \t\n ", "Use a password that is not just spaces."],
  ])("refuses %j", (password, message) => {
    expect(passwordProblem(password, "a@example.com")).toBe(message)
  })

  it("refuses the email itself, in any case and with stray spaces", () => {
    expect(passwordProblem("Shopper@Example.com", "shopper@example.com")).toBe("Use a password that is different from your email.")
    expect(passwordProblem(" shopper@example.com ", "SHOPPER@example.com")).toBe("Use a password that is different from your email.")
  })

  it("accepts 8 and 128 characters and passphrases with spaces", () => {
    expect(passwordProblem("12345678", "a@example.com")).toBeNull()
    expect(passwordProblem("x".repeat(128), "a@example.com")).toBeNull()
    expect(passwordProblem("correct horse battery", "a@example.com")).toBeNull()
  })
})

function run(url: string, body: unknown, headers: Record<string, string> = {}) {
  const router = express.Router()
  for (const route of passwordPolicyRoutes) router.post(route.matcher, ...route.middlewares)
  const native = jest.fn((_req: any, res: any) => res.sent("native"))
  router.post("/auth/:actor_type/:auth_provider/register", native)
  router.post("/auth/:actor_type/:auth_provider/update", native)
  return new Promise<{ native: boolean; error?: any }>((resolve) => {
    router.handle({ method: "POST", url, body, headers, params: {} }, { sent: () => resolve({ native: true }) },
      (error: any) => resolve({ native: native.mock.calls.length > 0, error }))
  })
}

describe("routes", () => {
  it.each([
    "/auth/customer/emailpass/register", "/auth/user/emailpass/register", "/auth/customer/EmailPass/register",
    "/auth/customer/%65mailpass/register", "/auth/customer/emailpass/Register/", "/AUTH/customer/emailpass/register",
    "/auth/customer/emailpass/update", "/auth/user/email%70ass/update", "/auth/customer/EMAILPASS/UPDATE",
  ])("refuses a short password on %s", async (url) => {
    const out = await run(url, { email: "a@example.com", password: "abc" })
    expect(out.native).toBe(false)
    expect(out.error?.type).toBe("invalid_data")
    expect(out.error?.message).toBe("Use at least 8 characters.")
  })

  it("lets a good password through to the installed handler", async () => {
    expect((await run("/auth/customer/emailpass/register", { email: "a@example.com", password: "long enough" })).native).toBe(true)
  })

  it("leaves other providers and a missing password to the installed handler", async () => {
    expect((await run("/auth/customer/google/register", { password: "abc" })).native).toBe(true)
    expect((await run("/auth/customer/emailpass/register", { email: "a@example.com" })).native).toBe(true)
  })

  it("refuses the email as password on update, reading it from the reset token", async () => {
    const jwt = require("jsonwebtoken")
    const token = jwt.sign({ entity_id: "shopper@example.com", purpose: "reset" }, "k")
    const out = await run("/auth/customer/emailpass/update", { password: "Shopper@example.com" }, { authorization: `Bearer ${token}` })
    expect(out.error?.message).toBe("Use a password that is different from your email.")
  })

  it("does not refuse sign-in (the login route)", async () => {
    const router = express.Router()
    for (const route of passwordPolicyRoutes) router.post(route.matcher, ...route.middlewares)
    const hit = jest.fn()
    await new Promise<void>((r) => {
      router.post("/auth/:actor_type/:auth_provider", (_q: any, _s: any) => { hit(); r() })
      router.handle({ method: "POST", url: "/auth/customer/emailpass", body: { email: "a@example.com", password: "abc" }, headers: {}, params: {} }, {}, () => r())
    })
    expect(hit).toHaveBeenCalled()
  })
})

describe("order against the installed routes", () => {
  it("runs before the installed /update middleware, which burns the single-use reset token", () => {
    const { RoutesSorter } = require("../../../../../../node_modules/@medusajs/framework/dist/http/routes-sorter.js")
    const installed = [
      { method: ["POST"], matcher: "/auth/:actor_type/:auth_provider/update", name: "installed-update" },
      { method: ["POST"], matcher: "/auth/:actor_type/:auth_provider/register", name: "installed-register" },
    ]
    const ours = passwordPolicyRoutes.map((route) => ({ ...route, name: "ours" }))
    const order = new RoutesSorter([...installed, ...ours]).sort().map((route: { name: string }) => route.name)
    expect(order.indexOf("ours")).toBeLessThan(order.indexOf("installed-update"))
    expect(order.indexOf("ours")).toBeLessThan(order.indexOf("installed-register"))
  })
})
