import { dirname, join } from "node:path"
import { decode } from "jsonwebtoken"
import { config, fakeContainer, fakeNotificationModule } from "./fakes"
import { handlePasswordReset, issueResetToken, passwordResetAdmission, requestAccountPasswordReset } from "../account-emails"
import * as emailConfig from "../config"
import { emailLifecycleRoutes } from "../rate-limits"

jest.mock("../config", () => ({
  __esModule: true,
  ...jest.requireActual("../config"),
  loadEmailRuntimeConfig: jest.fn(jest.requireActual("../config").loadEmailRuntimeConfig),
}))

const AuthService = require(join(dirname(require.resolve("@medusajs/auth/package.json")), "dist/services/auth-module.js")).default
const express = require("express")

function fixture(metadata: Record<string, string> = { customer_id: "cus_test" }) {
  const tokens = new Map<string, Record<string, any>>()
  const identity = { id: "provid_test", provider: "emailpass", entity_id: "SHOPPER@example.com", auth_identity_id: "auth_test", auth_identity: { id: "auth_test", app_metadata: metadata } }
  // Installed token issuance, invalidation and consumption; only persistence is synthetic.
  const auth = Object.create(AuthService.prototype)
  auth.providerIdentityService_ = { list: async (f: any) => f.entity_id === identity.entity_id ? [identity] : [], retrieve: async () => identity }
  auth.authPasswordResetTokenService_ = {
    list: async (f: any) => [...tokens.values()].filter((row) => Object.entries(f).every(([key, value]) => row[key] === value)),
    create: async (row: any) => { const id = `token_${tokens.size}`; tokens.set(id, { ...row, id }); return row },
    delete: async (ids: string | string[]) => { for (const id of [ids].flat()) tokens.delete(id) },
  }
  // Bypass the transaction decorator, retain the installed implementation and hash/TTL helpers.
  auth.createPasswordResetToken = (data: unknown) => auth.createPasswordResetToken_(data, { transactionManager: {}, manager: {} })
  auth.consumePasswordResetToken = (data: unknown) => auth.consumePasswordResetToken_(data, { transactionManager: {}, manager: {} })
  const notification = fakeNotificationModule()
  const world = fakeContainer({ identities: [identity], customers: metadata.customer_id ? [{ id: "cus_test", email: identity.entity_id }] : [] }, notification, { auth })
  const graph = world.query.graph.bind(world.query)
  world.query.graph = jest.fn(async (input) => input.entity === "user"
    ? { data: metadata.user_id ? [{ id: metadata.user_id, email: identity.entity_id, metadata: {} }] : [] }
    : graph(input))
  const runtime = config({ supportEmail: "support@example.com", storefrontUrl: "https://shop.example.com", backendUrl: "https://api.example.com", staffRecipients: [] })
  const request = async (actor: "customer" | "user", currentConfig = runtime) => {
    return requestAccountPasswordReset(world.container, identity.entity_id, actor, currentConfig)
  }
  const deliveredToken = () => {
    const text = notification.delivered.at(-1)!.content.text
    const url = text.match(/https:\/\/(?:shop|api)\.example\.com\/[^\s]+token=[^\s]+/)![0]
    return new URL(url).searchParams.get("token")!
  }
  const consume = async (token: string) => {
    const payload = decode(token) as { jti: string; exp: number; iat: number }
    expect(payload.exp - payload.iat).toBe(900)
    return auth.consumePasswordResetToken({ jti: payload.jti, provider: "emailpass", entity_id: identity.entity_id })
  }
  return { ...world, request, deliveredToken, consume, tokens, runtime }
}

it("preserves the delivered customer link after a wrong-actor staff request", async () => {
  const world = fixture()
  await world.request("customer")
  const token = world.deliveredToken()
  await world.request("user")
  expect(world.delivered).toHaveLength(1)
  await expect(world.consume(token)).resolves.toMatchObject({ auth_identity_id: "auth_test" })
  await expect(world.consume(token)).rejects.toThrow("Invalid token")
})

it("preserves the third delivered link when the fourth request cannot be emailed", async () => {
  const world = fixture()
  for (let i = 0; i < 3; i++) await world.request("customer")
  const token = world.deliveredToken()
  await world.request("customer")
  expect(world.delivered).toHaveLength(3)
  await expect(world.consume(token)).resolves.toMatchObject({ auth_identity_id: "auth_test" })
})

it.each(["wrong actor", "hourly limit"])("negative control: token issuance before %s admission revokes the delivered link", async (reason) => {
  const world = fixture()
  for (let i = 0; i < (reason === "hourly limit" ? 3 : 1); i++) await world.request("customer")
  const deliveredToken = world.deliveredToken()
  const actor = reason === "wrong actor" ? "user" : "customer"
  // This is the installed reset handler's old sequence: issue first, then dispatch the event.
  const token = await issueResetToken(world.container, "SHOPPER@example.com", actor)
  await handlePasswordReset(world.container, { entity_id: "SHOPPER@example.com", actor_type: actor, token }, world.runtime)
  expect(world.delivered).toHaveLength(reason === "hourly limit" ? 3 : 1)
  await expect(world.consume(deliveredToken)).rejects.toThrow("Invalid token")
})

it.each(["none", "allowlist", "erasure"])("preserves a delivered link when %s blocks its replacement", async (reason) => {
  const world = fixture()
  await world.request("customer")
  const token = world.deliveredToken()
  if (reason === "erasure") {
    const original = world.container.resolve
    world.container.resolve = (key) => key === "emailLifecycle" ? { listEmailSuppressions: async () => [{ id: "suppression_test" }] } : original(key)
  }
  await world.request("customer", reason === "none" ? { ...world.runtime, provider: "none" } : reason === "allowlist" ? { ...world.runtime, production: false, devAllowlist: [] } : world.runtime)
  expect(world.delivered).toHaveLength(1)
  await expect(world.consume(token)).resolves.toBeDefined()
})

it("does not issue a customer reset for a staff-only identity", async () => {
  const world = fixture({ user_id: "user_test" })
  await world.request("customer")
  expect(world.tokens.size).toBe(0)
  expect(world.delivered).toHaveLength(0)
})

it("recovers an interrupted registration with an entirely unbound emailpass identity", async () => {
  const world = fixture({})
  await world.request("customer")
  expect(world.delivered).toHaveLength(1)
  const token = world.deliveredToken()
  expect(decode(token)).toMatchObject({ entity_id: "SHOPPER@example.com", actor_type: "customer", purpose: "reset" })
  await world.request("user")
  expect(world.delivered).toHaveLength(1)
  await expect(world.consume(token)).resolves.toMatchObject({ auth_identity_id: "auth_test" })
  await expect(world.consume(token)).rejects.toThrow("Invalid token")
})

it.each(["none", "allowlist", "erasure", "hourly limit"])("retains %s admission for an interrupted registration", async (reason) => {
  const world = fixture({})
  await world.request("customer")
  expect(world.delivered).toHaveLength(1)
  if (reason === "hourly limit") {
    await world.request("customer")
    await world.request("customer")
  }
  const token = world.deliveredToken()
  if (reason === "erasure") {
    const original = world.container.resolve
    world.container.resolve = (key) => key === "emailLifecycle" ? { listEmailSuppressions: async () => [{ id: "suppression_test" }] } : original(key)
  }
  await world.request("customer", reason === "none" ? { ...world.runtime, provider: "none" } : reason === "allowlist" ? { ...world.runtime, production: false, devAllowlist: [] } : world.runtime)
  expect(world.delivered).toHaveLength(reason === "hourly limit" ? 3 : 1)
  await expect(world.consume(token)).resolves.toBeDefined()
})

it("does not substitute a case-folded identity for an interrupted registration", async () => {
  const world = fixture({})
  await requestAccountPasswordReset(world.container, "shopper@example.com", "customer", world.runtime)
  expect(world.tokens.size).toBe(0)
  expect(world.delivered).toHaveLength(0)
})

it("does not treat an identity bound to another actor as an interrupted customer registration", async () => {
  const world = fixture({ seller_id: "seller_test" })
  await world.request("customer")
  expect(world.tokens.size).toBe(0)
  expect(world.delivered).toHaveLength(0)
})

it("delivers a staff link and preserves it after a wrong-actor customer request", async () => {
  const world = fixture({ user_id: "user_test" })
  await world.request("user")
  const token = world.deliveredToken()
  expect(world.delivered[0].to).toBe("shopper@example.com")
  expect(world.delivered[0].content.text).toContain("https://api.example.com/app/reset-password?")
  await world.request("customer")
  expect(world.delivered).toHaveLength(1)
  await expect(world.consume(token)).resolves.toBeDefined()
})

it("intercepts the installed reset route before token issuance and preserves its neutral response", async () => {
  const world = fixture()
  const configSpy = jest.spyOn(emailConfig, "loadEmailRuntimeConfig").mockReturnValue(world.runtime)
  try {
    const route = emailLifecycleRoutes.find((entry) => entry.matcher === "/auth/:actor_type/:auth_provider/reset-password")!
    expect(route.middlewares).toContain(passwordResetAdmission)
    const frameworkHttp = dirname(require.resolve("@medusajs/framework/http"))
    const { RoutesSorter } = require(join(frameworkHttp, "routes-sorter.js"))
    const medusa = dirname(require.resolve("@medusajs/medusa/package.json"))
    const core = require(join(medusa, "dist/api/auth/middlewares.js")).authRoutesMiddlewares
      .find((entry: { matcher: string }) => entry.matcher === "/auth/:actor_type/:auth_provider/reset-password")
    const handler = { matcher: core.matcher, method: ["POST"], isRoute: true }
    expect(new RoutesSorter([core, route, handler]).sort()).toEqual([core, route, handler])
    const sendStatus = jest.fn()
    const next = jest.fn()
    const request = async (actor: string) => passwordResetAdmission({
      scope: world.container, params: { actor_type: actor, auth_provider: "emailpass" }, body: { identifier: "SHOPPER@example.com" },
    } as never, { sendStatus } as never, next)
    await request("customer")
    const token = world.deliveredToken()
    await request("user")
    await request("unsupported")
    expect(sendStatus.mock.calls).toEqual([[201], [201], [201]])
    expect(next).not.toHaveBeenCalled()
    expect(world.delivered).toHaveLength(1)
    await expect(world.consume(token)).resolves.toBeDefined()
  } finally {
    configSpy.mockRestore()
  }
})

it.each(["emailpass", "%65mailpass", "email%70ass"])("protects a delivered link when Express decodes provider %s", async (provider) => {
  const world = fixture()
  await world.request("customer")
  const token = world.deliveredToken()
  const configSpy = jest.spyOn(emailConfig, "loadEmailRuntimeConfig").mockReturnValue(world.runtime)
  try {
    const route = emailLifecycleRoutes.find((entry) => entry.middlewares.includes(passwordResetAdmission as never))!
    const router = express.Router()
    router.post(route.matcher, ...route.middlewares)
    const nativeHandler = jest.fn((_req, res) => res.sendStatus(201))
    router.post("/auth/:actor_type/:auth_provider/reset-password", nativeHandler)
    await new Promise<void>((resolve, reject) => router.handle({
      method: "POST", url: `/auth/user/${provider}/reset-password`,
      scope: world.container, body: { identifier: "SHOPPER@example.com" },
    }, { sendStatus: (status: number) => { expect(status).toBe(201); resolve() } }, reject))
    expect(nativeHandler).not.toHaveBeenCalled()
    expect(world.delivered).toHaveLength(1)
    await expect(world.consume(token)).resolves.toBeDefined()
  } finally {
    configSpy.mockRestore()
  }
})

it("leaves other auth providers on their installed reset handler", async () => {
  const next = jest.fn()
  const sendStatus = jest.fn()
  await passwordResetAdmission({ params: { actor_type: "customer", auth_provider: "other" }, body: { identifier: "SHOPPER@example.com" } } as never, { sendStatus } as never, next)
  expect(next).toHaveBeenCalledWith()
  expect(sendStatus).not.toHaveBeenCalled()
})

it("answers the neutral 201 before admission, token issue and sending finish, for known and unknown identifiers", async () => {
  const world = fixture()
  const configSpy = jest.spyOn(emailConfig, "loadEmailRuntimeConfig").mockReturnValue(world.runtime)
  try {
    const order: string[] = []
    // Hold the reset work open at its first graph read so we can see the response goes out first.
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const graph = world.query.graph.bind(world.query)
    world.query.graph = jest.fn(async (input) => { await gate; order.push("work"); return graph(input) })
    const sendStatus = jest.fn((status: number) => { order.push(`response ${status}`) })
    const pending = passwordResetAdmission({
      scope: world.container, params: { actor_type: "customer", auth_provider: "emailpass" }, body: { identifier: "SHOPPER@example.com" },
    } as never, { sendStatus } as never, jest.fn())
    await new Promise((resolve) => setImmediate(resolve))
    expect(order).toEqual(["response 201"])
    expect(world.delivered).toHaveLength(0)
    release()
    await pending
    expect(order[0]).toBe("response 201")
    expect(world.delivered).toHaveLength(1)
  } finally {
    configSpy.mockRestore()
  }
})

it("logs and never surfaces a failure of the work done after the response", async () => {
  const sendStatus = jest.fn()
  const error = jest.fn()
  const scope = { resolve: () => { throw new Error("boom") } }
  const errorScope = { resolve: (key: string) => (key === "logger" ? { error, warn: jest.fn(), info: jest.fn() } : scope.resolve()) }
  await expect(passwordResetAdmission({
    scope: errorScope, params: { actor_type: "customer", auth_provider: "emailpass" }, body: { identifier: "x@example.com" },
  } as never, { sendStatus } as never, jest.fn())).resolves.toBeUndefined()
  expect(sendStatus).toHaveBeenCalledWith(201)
})
