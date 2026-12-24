import { join } from "node:path"
import { sign } from "jsonwebtoken"
import { staffCreationProviderGate } from "../creation-auth"
import { staffRoutes } from "../routes"

const coreApi = join(__dirname, "../../../../../../node_modules/@medusajs/medusa/dist/api")
const { authRoutesMiddlewares } = require(join(coreApi, "auth/middlewares.js"))
const { cloudRoutesMiddlewares } = require(join(coreApi, "cloud/middlewares.js"))
const tokenKey = "staff-auth-test-key"

function fixture(path: string, providers = ["emailpass"]) {
  const req = {
    originalUrl: path, url: path, params: { auth_provider: path.split("/")[2] }, headers: {} as Record<string, string>,
    scope: { resolve: (key: string) => {
      if (key === "configModule") return { projectConfig: { http: { jwtSecret: tokenKey, authMethodsPerActor: { user: providers } } } }
      if (key === "logger") return { error: () => undefined, warn: () => undefined, debug: () => undefined }
      throw new Error(`Unexpected service ${key}`)
    } },
  }
  const res = { statusCode: 200, status: (code: number) => { res.statusCode = code; return res }, json: jest.fn() }
  const next = jest.fn()
  const core = path.startsWith("/auth/") ? authRoutesMiddlewares.find((route: { matcher: string }) => route.matcher === "/auth/:auth_provider/user") : cloudRoutesMiddlewares.find((route: { matcher: string }) => route.matcher === path)
  return { req, res, next, core }
}

it.each(["/auth/emailpass/user", "/cloud/auth/users"])("the registered core middleware rejects unauthenticated %s", async (path) => {
  const f = fixture(path)
  for (const middleware of f.core.middlewares) await middleware(f.req, f.res, f.next)
  expect(f.res.statusCode).toBe(401)
})

it.each(["/auth/cloud/user", "/cloud/auth/users"])("rejects configuration-disallowed provider on %s", async (path) => {
  const f = fixture(path)
  await expect(staffCreationProviderGate(f.req as never, f.res as never, f.next)).rejects.toThrow(/not allowed to use the auth provider cloud/)
  expect(f.next).not.toHaveBeenCalled()
})

it.each(["/auth/emailpass/user", "/cloud/auth/users"])("permits a signed, unregistered user on configured %s", async (path) => {
  const f = fixture(path, ["emailpass", "cloud"])
  f.req.headers.authorization = `Bearer ${sign({ actor_type: "user", auth_identity_id: "auth_pending", app_metadata: {}, user_metadata: { email: "pending@example.com" } }, tokenKey, { expiresIn: "1h" })}`
  for (const middleware of f.core.middlewares) await middleware(f.req, f.res, f.next)
  expect(f.res.statusCode).toBe(200)
  expect(f.req).toHaveProperty("auth_context.auth_identity_id", "auth_pending")
  await staffCreationProviderGate(f.req as never, f.res as never, f.next)
})

it.each(["/auth/emailpass/user", "/cloud/auth/users"])("rejects a customer token on %s", async (path) => {
  const f = fixture(path, ["emailpass", "cloud"])
  f.req.headers.authorization = `Bearer ${sign({ actor_type: "customer", auth_identity_id: "auth_customer" }, tokenKey, { expiresIn: "1h" })}`
  for (const middleware of f.core.middlewares) await middleware(f.req, f.res, f.next)
  expect(f.res.statusCode).toBe(401)
})

it("registers the provider guard on both staff creation overrides", () => {
  for (const matcher of ["/auth/:auth_provider/user", "/cloud/auth/users"]) {
    expect(staffRoutes).toEqual(expect.arrayContaining([expect.objectContaining({ matcher, methods: ["POST"], middlewares: [staffCreationProviderGate] })]))
  }
})

it.each(["/auth/emailpass/user", "/cloud/auth/users"])("preserves the declared session policy on %s", async (path) => {
  const f = fixture(path, ["emailpass", "cloud"])
  Object.assign(f.req, { session: { auth_context: { actor_type: "user", auth_identity_id: "auth_pending", app_metadata: {}, user_metadata: {} } } })
  for (const middleware of f.core.middlewares) await middleware(f.req, f.res, f.next)
  expect(f.res.statusCode).toBe(path.startsWith("/auth/") ? 401 : 200)
})

it.each(["/auth/emailpass/user", "/cloud/auth/users"])("rejects an expired identity token on %s", async (path) => {
  const f = fixture(path, ["emailpass", "cloud"])
  f.req.headers.authorization = `Bearer ${sign({ actor_type: "user", auth_identity_id: "auth_pending" }, tokenKey, { expiresIn: -1 })}`
  for (const middleware of f.core.middlewares) await middleware(f.req, f.res, f.next)
  expect(f.res.statusCode).toBe(401)
})

it.each(["/auth/emailpass/user", "/cloud/auth/users"].flatMap((path) => ["basic", "bearer", "session"].map((credential) => ({ path, credential }))))
("rejects an integration API key using $credential on staff creation $path", async ({ path, credential }) => {
  const f = fixture(path, ["emailpass", "cloud"])
  const context = { actor_type: "api-key", actor_id: "apk_test", auth_identity_id: "auth_key", app_metadata: { role: "integration" } }
  if (credential === "basic") f.req.headers.authorization = `Basic ${Buffer.from("sk_example:").toString("base64")}`
  if (credential === "bearer") f.req.headers.authorization = `Bearer ${sign(context, tokenKey, { expiresIn: "1h" })}`
  if (credential === "session") Object.assign(f.req, { session: { auth_context: context } })
  for (const middleware of f.core.middlewares) await middleware(f.req, f.res, f.next)
  expect(f.res.statusCode).toBe(401)
  expect(f.req).not.toHaveProperty("auth_context")
})
