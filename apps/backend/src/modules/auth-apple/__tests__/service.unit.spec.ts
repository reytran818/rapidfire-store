import type { AuthIdentityProviderService } from "@medusajs/framework/types"
import { AppleAuthService } from "../service"
import { CLIENT_ID, NOW, goodClaims, makeEcKey, makeRsaKey, signRs256 } from "./helpers"

const rsa = makeRsaKey("kid-1")
const ec = makeEcKey()
const CALLBACK = "https://shop.example/us/account/auth/apple/callback"

function makeService(idTokenFor: (code: string) => string | null) {
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    const params = new URLSearchParams(init.body)
    const idToken = idTokenFor(params.get("code") ?? "")
    if (!idToken) {
      return { ok: false, status: 400, json: async () => ({}) }
    }
    expect(params.get("grant_type")).toBe("authorization_code")
    expect(params.get("client_id")).toBe(CLIENT_ID)
    expect(params.get("redirect_uri")).toBe(CALLBACK)
    expect(params.get("client_secret")?.split(".")).toHaveLength(3)
    return { ok: true, status: 200, json: async () => ({ id_token: idToken }) }
  }) as unknown as typeof fetch
  return new AppleAuthService(
    { logger: { warn: () => undefined } },
    { clientId: CLIENT_ID, teamId: "TEAM123456", keyId: "KEY1234567", privateKey: ec.pem, callbackUrl: CALLBACK },
    { getJwks: async () => ({ keys: [rsa.jwk] }), fetchImpl }
  )
}

function makeIdentityService() {
  const states = new Map<string, Record<string, unknown>>()
  const identities = new Map<string, Record<string, unknown>>()
  const service = {
    setState: async (k: string, v: Record<string, unknown>) => void states.set(k, v),
    getState: async (k: string) => {
      const v = states.get(k) ?? null
      states.delete(k)
      return v
    },
    retrieve: async ({ entity_id }: { entity_id: string }) => {
      const found = identities.get(entity_id)
      if (!found) {
        throw Object.assign(new Error("not found"), { type: "not_found" })
      }
      return found
    },
    create: async (data: { entity_id: string; user_metadata?: Record<string, unknown> }) => {
      const row = { id: `au_${data.entity_id}`, ...data }
      identities.set(data.entity_id, row)
      return row
    },
    update: async () => ({}),
  } as unknown as AuthIdentityProviderService
  return { service, states, identities }
}

async function start(svc: AppleAuthService, ids: ReturnType<typeof makeIdentityService>) {
  const res = await svc.authenticate({ query: {}, body: {} } as never, ids.service)
  const url = new URL((res as { location: string }).location)
  return { url, state: url.searchParams.get("state")!, nonce: url.searchParams.get("nonce")! }
}

describe("AppleAuthService", () => {
  const originalNow = Date.now
  beforeAll(() => {
    Date.now = () => NOW * 1000
  })
  afterAll(() => {
    Date.now = originalNow
  })

  it("builds Apple's authorize URL with form_post, name+email scope, state and nonce, from configuration only", async () => {
    const ids = makeIdentityService()
    const svc = makeService(() => null)
    const { url, state, nonce } = await start(svc, ids)
    expect(url.origin + url.pathname).toBe("https://appleid.apple.com/auth/authorize")
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID)
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK)
    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("response_mode")).toBe("form_post")
    expect(url.searchParams.get("scope")).toBe("name email")
    expect(state).toHaveLength(64)
    expect(nonce).toHaveLength(64)
    expect(ids.states.get(state)).toMatchObject({ nonce, callback_url: CALLBACK })
    // a client cannot pick the redirect target
    const res = await svc.authenticate({ query: {}, body: { callback_url: "https://evil.example" } } as never, ids.service)
    expect((res as { location: string }).location).not.toContain("evil.example")
  })

  it("creates the identity from a valid callback, with the verified email and the first-consent name", async () => {
    const ids = makeIdentityService()
    const { state, nonce } = await start(
      makeService(() => null),
      ids
    )
    const svc = makeService(() => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce })))
    const res = await svc.validateCallback(
      { query: { code: "c1", state, user: JSON.stringify({ name: { firstName: "Ana", lastName: "Lee" } }) } } as never,
      ids.service
    )
    expect(res.success).toBe(true)
    expect(ids.identities.get("001234.abcdef.0001")).toMatchObject({
      user_metadata: { email: "shopper@example.com", email_verified: true, given_name: "Ana", family_name: "Lee" },
    })
  })

  it("accepts a private relay address as it is", async () => {
    const ids = makeIdentityService()
    const { state, nonce } = await start(makeService(() => null), ids)
    const relay = "abc123xyz@privaterelay.appleid.com"
    const svc = makeService(() => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce, email: relay, is_private_email: "true" })))
    const res = await svc.validateCallback({ query: { code: "c", state } } as never, ids.service)
    expect(res.success).toBe(true)
    expect(ids.identities.get("001234.abcdef.0001")).toMatchObject({ user_metadata: { email: relay, is_private_email: true } })
  })

  it("signs a returning user in without touching the stored identity (no name on later logins)", async () => {
    const ids = makeIdentityService()
    for (const withName of [true, false]) {
      const { state, nonce } = await start(makeService(() => null), ids)
      const svc = makeService(() => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce })))
      const user = withName ? JSON.stringify({ name: { firstName: "Ana" } }) : undefined
      const res = await svc.validateCallback({ query: { code: "c", state, ...(user ? { user } : {}) } } as never, ids.service)
      expect(res.success).toBe(true)
    }
    expect(ids.identities.size).toBe(1)
  })

  it("rejects a forged id_token, a wrong nonce, and an unverified or missing email", async () => {
    for (const make of [
      (nonce: string) => signRs256(makeRsaKey("kid-1").privateKey, "kid-1", goodClaims({ nonce })),
      () => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce: "not-the-one" })),
      (nonce: string) => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce, email_verified: "false" })),
      (nonce: string) => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce, email: undefined })),
      (nonce: string) => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce, aud: "com.other" })),
      (nonce: string) => signRs256(rsa.privateKey, "kid-1", goodClaims({ nonce, exp: NOW - 7200 })),
    ]) {
      const ids = makeIdentityService()
      const { state, nonce } = await start(makeService(() => null), ids)
      const res = await makeService(() => make(nonce)).validateCallback({ query: { code: "c", state } } as never, ids.service)
      expect(res.success).toBe(false)
      expect(ids.identities.size).toBe(0)
    }
  })

  it("rejects a missing code, an unknown or reused state, a failed exchange and an Apple error", async () => {
    const ids = makeIdentityService()
    const svc = makeService(() => null)
    expect((await svc.validateCallback({ query: { state: "x" } } as never, ids.service)).success).toBe(false)
    expect((await svc.validateCallback({ query: { code: "c", state: "nope" } } as never, ids.service)).success).toBe(false)
    expect((await svc.validateCallback({ query: { code: "c" } } as never, ids.service)).success).toBe(false)
    expect((await svc.validateCallback({ query: { error: "user_cancelled_authorize" } } as never, ids.service)).success).toBe(false)
    const { state } = await start(svc, ids)
    expect((await svc.validateCallback({ query: { code: "bad", state } } as never, ids.service)).success).toBe(false)
    // state is single use
    expect((await svc.validateCallback({ query: { code: "bad", state } } as never, ids.service)).success).toBe(false)
  })

  it("refuses registration and validates its options", async () => {
    await expect(makeService(() => null).register()).rejects.toThrow(/does not support registration/)
    expect(() => AppleAuthService.validateOptions({ clientId: "a" })).toThrow(/APPLE_TEAM_ID/)
    expect(() =>
      AppleAuthService.validateOptions({ clientId: "a", teamId: "b", keyId: "c", privateKey: "nope", callbackUrl: "https://x" })
    ).toThrow(/APPLE_PRIVATE_KEY/)
    expect(() =>
      AppleAuthService.validateOptions({ clientId: "a", teamId: "b", keyId: "c", privateKey: ec.pem, callbackUrl: "https://x" })
    ).not.toThrow()
  })
})
