import { createSign, generateKeyPairSync, sign } from "node:crypto"
import type { KeyObject } from "node:crypto"
import type { AppleJwk } from "../lib/apple-jwt"

const b64 = (v: Buffer | string) => Buffer.from(v).toString("base64url")

export function makeRsaKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid, alg: "RS256", use: "sig" } as AppleJwk
  return { privateKey, jwk, kid }
}

export function signRs256(privateKey: KeyObject, kid: string, claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const head = b64(JSON.stringify({ alg: "RS256", kid, ...header }))
  const body = b64(JSON.stringify(claims))
  const signer = createSign("RSA-SHA256")
  signer.update(`${head}.${body}`)
  return `${head}.${body}.${b64(signer.sign(privateKey))}`
}

export function makeEcKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  return {
    publicKey,
    privateKey,
    pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  }
}

export const CLIENT_ID = "com.rapidfire.web"
export const NOW = 1_800_000_000

export function goodClaims(overrides: Record<string, unknown> = {}) {
  return {
    iss: "https://appleid.apple.com",
    aud: CLIENT_ID,
    sub: "001234.abcdef.0001",
    iat: NOW - 10,
    exp: NOW + 600,
    nonce: "nonce-123",
    email: "Shopper@Example.com",
    email_verified: "true",
    is_private_email: "false",
    ...overrides,
  }
}

export { sign }
