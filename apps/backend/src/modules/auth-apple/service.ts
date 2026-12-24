import { randomBytes } from "node:crypto"
import type { KeyObject } from "node:crypto"
import type {
  AuthenticationInput,
  AuthenticationResponse,
  AuthIdentityProviderService,
} from "@medusajs/framework/types"
import { AbstractAuthModuleProvider, MedusaError } from "@medusajs/framework/utils"
import {
  APPLE_AUTHORIZE_URL,
  APPLE_TOKEN_URL,
  AppleTokenError,
  createCachedJwksFetcher,
  createClientSecret,
  isTrue,
  loadPrivateKey,
  parseAppleUserField,
  verifyIdToken,
} from "./lib/apple-jwt"
import type { JwksFetcher } from "./lib/apple-jwt"

export type AppleAuthOptions = {
  /** The Services ID (not the App ID), for example com.rapidfire.web */
  clientId: string
  teamId: string
  keyId: string
  /** Contents of the AuthKey_XXXX.p8 file */
  privateKey: string
  /** Where Apple POSTs the result: https://<storefront>/us/account/auth/apple/callback */
  callbackUrl: string
}

type Dependencies = { logger?: { warn: (m: string) => void } }

// Sign in with Apple as a Medusa auth provider (registered as "apple", only for the customer actor).
//
// Flow: authenticate() returns Apple's authorize URL (response_type=code, response_mode=form_post,
// scope "name email", state + nonce kept server side). Apple POSTs code + state (+ `user` on the very
// first consent) to the callback URL; the storefront hands those to validateCallback(), which
// exchanges the code with an ES256 client secret, verifies the id_token (signature, iss, aud, exp,
// nonce) and finds or creates the provider identity keyed by Apple's stable `sub`.
//
// Apple is the only source of truth for the email: it is read from the verified id_token, never from
// the unsigned `user` field. Private relay addresses (xxx@privaterelay.appleid.com) are normal,
// deliverable addresses and are accepted as they are.
export class AppleAuthService extends AbstractAuthModuleProvider {
  static identifier = "apple"
  static DISPLAY_NAME = "Sign in with Apple"

  protected config_: AppleAuthOptions
  protected logger_?: Dependencies["logger"]
  protected privateKey_: KeyObject
  protected getJwks_: JwksFetcher
  protected fetch_: typeof fetch

  static validateOptions(options: Record<string, unknown>) {
    for (const [name, key] of [
      ["APPLE_CLIENT_ID", "clientId"],
      ["APPLE_TEAM_ID", "teamId"],
      ["APPLE_KEY_ID", "keyId"],
      ["APPLE_PRIVATE_KEY", "privateKey"],
      ["APPLE_CALLBACK_URL", "callbackUrl"],
    ] as const) {
      if (typeof options?.[key] !== "string" || !(options[key] as string).trim()) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `Apple sign-in needs ${name}`)
      }
    }
    // Fail at boot, not at the first shopper's click.
    try {
      loadPrivateKey(options.privateKey as string)
    } catch (error) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `APPLE_PRIVATE_KEY is not a usable .p8 key: ${(error as Error).message}`
      )
    }
  }

  constructor(
    cradle: Dependencies,
    options: AppleAuthOptions,
    overrides: { getJwks?: JwksFetcher; fetchImpl?: typeof fetch } = {}
  ) {
    // @ts-expect-error the abstract base takes the full cradle
    super(...arguments)
    this.config_ = options
    this.logger_ = cradle?.logger
    this.privateKey_ = loadPrivateKey(options.privateKey)
    this.fetch_ = overrides.fetchImpl ?? fetch
    this.getJwks_ = overrides.getJwks ?? createCachedJwksFetcher(this.fetch_)
  }

  async register(): Promise<AuthenticationResponse> {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Apple does not support registration. Use method `authenticate` instead."
    )
  }

  async authenticate(
    data: AuthenticationInput,
    authIdentityService: AuthIdentityProviderService
  ): Promise<AuthenticationResponse> {
    const query = data.query ?? {}
    if (query.error) {
      return { success: false, error: `Apple sign-in failed: ${query.error}` }
    }
    const stateKey = randomBytes(32).toString("hex")
    const nonce = randomBytes(32).toString("hex")
    // The redirect target is fixed by configuration: a client cannot choose where Apple sends the code.
    await authIdentityService.setState(stateKey, { nonce, callback_url: this.config_.callbackUrl })
    return { success: true, location: this.buildAuthorizeUrl(stateKey, nonce) }
  }

  buildAuthorizeUrl(state: string, nonce: string): string {
    const url = new URL(APPLE_AUTHORIZE_URL)
    url.searchParams.set("client_id", this.config_.clientId)
    url.searchParams.set("redirect_uri", this.config_.callbackUrl)
    url.searchParams.set("response_type", "code")
    // form_post is mandatory when the name or email scope is requested.
    url.searchParams.set("response_mode", "form_post")
    url.searchParams.set("scope", "name email")
    url.searchParams.set("state", state)
    url.searchParams.set("nonce", nonce)
    return url.toString()
  }

  async validateCallback(
    data: AuthenticationInput,
    authIdentityService: AuthIdentityProviderService
  ): Promise<AuthenticationResponse> {
    const query = data.query ?? {}
    const body = (data.body ?? {}) as Record<string, unknown>
    const pick = (name: string): string | undefined => {
      const value = query[name] ?? body[name]
      return typeof value === "string" && value ? value : undefined
    }

    const error = pick("error")
    if (error) {
      // user_cancelled_authorize is a normal outcome, not a fault.
      return { success: false, error: `Apple sign-in was not completed (${error.slice(0, 60)})` }
    }
    const code = pick("code")
    if (!code) {
      return { success: false, error: "No code provided" }
    }
    const stateKey = pick("state")
    if (!stateKey) {
      return { success: false, error: "No state provided, or session expired" }
    }
    // Single use: getState consumes the key.
    const state = await authIdentityService.getState(stateKey)
    if (!state || typeof state.nonce !== "string" || typeof state.callback_url !== "string") {
      return { success: false, error: "No state provided, or session expired" }
    }

    try {
      const idToken = await this.exchangeCode_(code, state.callback_url)
      const claims = await verifyIdToken({
        idToken,
        clientId: this.config_.clientId,
        expectedNonce: state.nonce,
        getJwks: this.getJwks_,
      })

      if (!claims.email || !isTrue(claims.email_verified)) {
        return {
          success: false,
          error: "Apple did not return a verified email address, cannot proceed with authentication",
        }
      }

      const name = parseAppleUserField(pick("user"))
      const userMetadata: Record<string, unknown> = {
        email: claims.email.toLowerCase(),
        email_verified: true,
        is_private_email: isTrue(claims.is_private_email),
        ...(name.given_name ? { given_name: name.given_name } : {}),
        ...(name.family_name ? { family_name: name.family_name } : {}),
      }

      let authIdentity
      try {
        authIdentity = await authIdentityService.retrieve({ entity_id: claims.sub })
      } catch (retrieveError) {
        if ((retrieveError as { type?: string }).type !== MedusaError.Types.NOT_FOUND) {
          return { success: false, error: (retrieveError as Error).message }
        }
        authIdentity = await authIdentityService.create({
          entity_id: claims.sub,
          user_metadata: userMetadata,
        })
      }
      return { success: true, authIdentity }
    } catch (failure) {
      if (failure instanceof AppleTokenError || failure instanceof MedusaError) {
        return { success: false, error: failure.message }
      }
      this.logger_?.warn(`[apple-auth] callback failed: ${(failure as Error).message}`)
      return { success: false, error: "Apple sign-in failed" }
    }
  }

  protected async exchangeCode_(code: string, redirectUri: string): Promise<string> {
    const clientSecret = createClientSecret({
      teamId: this.config_.teamId,
      keyId: this.config_.keyId,
      clientId: this.config_.clientId,
      privateKey: this.privateKey_,
    })
    const response = await this.fetch_(APPLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        client_id: this.config_.clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }).toString(),
    })
    if (!response.ok) {
      throw new AppleTokenError(`Could not exchange the Apple code (${response.status})`)
    }
    const json = (await response.json()) as { id_token?: unknown }
    if (typeof json.id_token !== "string" || !json.id_token) {
      throw new AppleTokenError("Apple did not return an id_token")
    }
    return json.id_token
  }
}

export default AppleAuthService
