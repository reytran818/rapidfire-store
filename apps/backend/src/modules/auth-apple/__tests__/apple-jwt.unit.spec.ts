import { createPublicKey, verify } from "node:crypto"
import {
  AppleTokenError,
  createCachedJwksFetcher,
  createClientSecret,
  loadPrivateKey,
  normalizePrivateKey,
  parseAppleUserField,
  verifyIdToken,
} from "../lib/apple-jwt"
import { CLIENT_ID, NOW, goodClaims, makeEcKey, makeRsaKey, signRs256 } from "./helpers"

const key = makeRsaKey("kid-1")
const other = makeRsaKey("kid-2")
const getJwks = async () => ({ keys: [key.jwk, other.jwk] })

function run(idToken: string, overrides: Partial<Parameters<typeof verifyIdToken>[0]> = {}) {
  return verifyIdToken({ idToken, clientId: CLIENT_ID, expectedNonce: "nonce-123", getJwks, now: NOW, ...overrides })
}

describe("Apple id_token verification", () => {
  it("accepts a correctly signed token and returns its claims", async () => {
    const claims = await run(signRs256(key.privateKey, "kid-1", goodClaims()))
    expect(claims.sub).toBe("001234.abcdef.0001")
    expect(claims.email).toBe("Shopper@Example.com")
  })

  it("accepts a token whose nonce check and clock are within skew", async () => {
    await expect(run(signRs256(key.privateKey, "kid-1", goodClaims({ exp: NOW - 30 })))).resolves.toBeTruthy()
  })

  it("rejects a wrong issuer", async () => {
    const token = signRs256(key.privateKey, "kid-1", goodClaims({ iss: "https://evil.example" }))
    await expect(run(token)).rejects.toThrow(/issuer/)
  })

  it("rejects a token for another client (aud), including an audience array", async () => {
    await expect(run(signRs256(key.privateKey, "kid-1", goodClaims({ aud: "com.other.app" })))).rejects.toThrow(/different client/)
    await expect(run(signRs256(key.privateKey, "kid-1", goodClaims({ aud: [CLIENT_ID, "com.other"] })))).rejects.toThrow(/different client/)
  })

  it("rejects an expired token", async () => {
    const token = signRs256(key.privateKey, "kid-1", goodClaims({ exp: NOW - 3600 }))
    await expect(run(token)).rejects.toThrow(/expired/)
  })

  it("rejects a token issued in the future", async () => {
    const token = signRs256(key.privateKey, "kid-1", goodClaims({ iat: NOW + 3600, exp: NOW + 7200 }))
    await expect(run(token)).rejects.toThrow(/future/)
  })

  it("rejects a wrong or missing nonce", async () => {
    await expect(run(signRs256(key.privateKey, "kid-1", goodClaims({ nonce: "other" })))).rejects.toThrow(/nonce/)
    const { nonce: _n, ...noNonce } = goodClaims()
    await expect(run(signRs256(key.privateKey, "kid-1", noNonce))).rejects.toThrow(/nonce/)
    await expect(run(signRs256(key.privateKey, "kid-1", goodClaims()), { expectedNonce: "" })).rejects.toThrow(/nonce/)
  })

  it("rejects a forged signature (signed with a different key under the same kid)", async () => {
    const forged = signRs256(other.privateKey, "kid-1", goodClaims())
    await expect(run(forged)).rejects.toThrow(/signature/)
  })

  it("rejects a tampered payload", async () => {
    const [h, , s] = signRs256(key.privateKey, "kid-1", goodClaims()).split(".")
    const tamperedBody = Buffer.from(JSON.stringify(goodClaims({ sub: "attacker", email: "victim@example.com" }))).toString("base64url")
    await expect(run(`${h}.${tamperedBody}.${s}`)).rejects.toThrow(/signature/)
  })

  it("rejects an unknown key id and alg none / HS256", async () => {
    await expect(run(signRs256(key.privateKey, "kid-9", goodClaims()))).rejects.toThrow(/unknown key/)
    const none = `${Buffer.from('{"alg":"none","kid":"kid-1"}').toString("base64url")}.${Buffer.from(JSON.stringify(goodClaims())).toString("base64url")}.`
    await expect(run(none)).rejects.toThrow(AppleTokenError)
    const hs = signRs256(key.privateKey, "kid-1", goodClaims(), { alg: "HS256" })
    await expect(run(hs)).rejects.toThrow(/RS256/)
  })

  it("rejects malformed tokens", async () => {
    await expect(run("not-a-jwt")).rejects.toThrow(/malformed/)
    await expect(run("a.b.c")).rejects.toThrow(AppleTokenError)
  })

  it("rejects a token with no subject", async () => {
    const { sub: _s, ...noSub } = goodClaims()
    await expect(run(signRs256(key.privateKey, "kid-1", noSub))).rejects.toThrow(/subject/)
  })
})

describe("Apple client secret", () => {
  it("is an ES256 JWT with the team, key id, audience and Services ID, verifiable with the public key", () => {
    const ec = makeEcKey()
    const secret = createClientSecret({
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      clientId: CLIENT_ID,
      privateKey: loadPrivateKey(ec.pem),
      now: NOW,
    })
    const [h, p, s] = secret.split(".")
    const header = JSON.parse(Buffer.from(h, "base64url").toString())
    const payload = JSON.parse(Buffer.from(p, "base64url").toString())
    expect(header).toEqual({ alg: "ES256", kid: "KEY1234567", typ: "JWT" })
    expect(payload).toEqual({ iss: "TEAM123456", iat: NOW, exp: NOW + 600, aud: "https://appleid.apple.com", sub: CLIENT_ID })
    const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey(ec.pem), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))
    expect(ok).toBe(true)
  })

  it("accepts the key with escaped newlines and quotes, and rejects a non-EC key", () => {
    const ec = makeEcKey()
    const escaped = `"${ec.pem.replace(/\n/g, "\\n")}"`
    expect(normalizePrivateKey(escaped)).toBe(ec.pem.trim())
    expect(() => loadPrivateKey(escaped)).not.toThrow()
    expect(() => loadPrivateKey(key.privateKey.export({ type: "pkcs8", format: "pem" }).toString())).toThrow(/EC/)
    expect(() => loadPrivateKey("garbage")).toThrow()
  })
})

describe("Apple first-consent user field", () => {
  it("reads the name, trims and cuts it, and ignores anything else", () => {
    expect(parseAppleUserField('{"name":{"firstName":" Ana ","lastName":"Lee"},"email":"x@y.z"}')).toEqual({ given_name: "Ana", family_name: "Lee" })
    expect(parseAppleUserField(JSON.stringify({ name: { firstName: "<b>A".padEnd(200, "a") } })).given_name).toHaveLength(60)
    expect(parseAppleUserField("not json")).toEqual({})
    expect(parseAppleUserField(undefined)).toEqual({})
    expect(parseAppleUserField(JSON.stringify({ name: { firstName: 5 } }))).toEqual({ given_name: undefined, family_name: undefined })
  })
})

describe("Apple JWKS refresh on an unknown key id", () => {
  const body = (keys: unknown[]) => ({ ok: true, status: 200, json: async () => ({ keys }) })

  it("refetches once when the kid is unknown and verifies with the rotated key", async () => {
    const rotated = makeRsaKey("kid-new")
    let calls = 0
    let clock = 1_000_000
    const fetchImpl = (async () => {
      calls++
      return body(calls === 1 ? [key.jwk] : [key.jwk, rotated.jwk])
    }) as unknown as typeof fetch
    const getJwks = createCachedJwksFetcher(fetchImpl, 3_600_000, 60_000, () => clock)
    await getJwks()
    clock += 120_000
    const claims = await verifyIdToken({
      idToken: signRs256(rotated.privateKey, "kid-new", goodClaims()),
      clientId: CLIENT_ID,
      expectedNonce: "nonce-123",
      getJwks,
      now: NOW,
    })
    expect(claims.sub).toBeTruthy()
    expect(calls).toBe(2)
  })

  it("refetches at most once a minute, however many unknown kids arrive", async () => {
    let calls = 0
    let clock = 1_000_000
    const fetchImpl = (async () => {
      calls++
      return body([key.jwk])
    }) as unknown as typeof fetch
    const getJwks = createCachedJwksFetcher(fetchImpl, 3_600_000, 60_000, () => clock)
    const bad = signRs256(other.privateKey, "kid-unknown", goodClaims())
    for (let i = 0; i < 5; i++) {
      await expect(verifyIdToken({ idToken: bad, clientId: CLIENT_ID, expectedNonce: "nonce-123", getJwks, now: NOW })).rejects.toThrow(/unknown key/)
    }
    expect(calls).toBe(1)
    clock += 61_000
    await expect(verifyIdToken({ idToken: bad, clientId: CLIENT_ID, expectedNonce: "nonce-123", getJwks, now: NOW })).rejects.toThrow(/unknown key/)
    expect(calls).toBe(2)
  })

  it("does not refetch for a known kid within the hour", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return body([key.jwk])
    }) as unknown as typeof fetch
    const getJwks = createCachedJwksFetcher(fetchImpl)
    for (let i = 0; i < 3; i++) {
      await verifyIdToken({ idToken: signRs256(key.privateKey, "kid-1", goodClaims()), clientId: CLIENT_ID, expectedNonce: "nonce-123", getJwks, now: NOW })
    }
    expect(calls).toBe(1)
  })
})
