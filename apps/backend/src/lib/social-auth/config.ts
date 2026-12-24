import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

// Social sign-in configuration, read from the environment. Both providers are DORMANT unless every
// variable they need is set (like the OctoSwitch plugin), so a store without credentials behaves
// exactly as before: only emailpass is registered and no button is shown.
//
//   Google (official @medusajs/medusa/auth-google): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_CALLBACK_URL
//   Apple (custom src/modules/auth-apple): APPLE_CLIENT_ID (Services ID), APPLE_TEAM_ID, APPLE_KEY_ID,
//                                          APPLE_PRIVATE_KEY (.p8 contents), APPLE_CALLBACK_URL

export const SOCIAL_PROVIDERS = ["google", "apple"] as const
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number]

export function isSocialProvider(value: unknown): value is SocialProvider {
  return typeof value === "string" && (SOCIAL_PROVIDERS as readonly string[]).includes(value)
}

type Env = Record<string, string | undefined>

const REQUIRED: Record<SocialProvider, string[]> = {
  google: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALLBACK_URL"],
  apple: ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY", "APPLE_CALLBACK_URL"],
}

function present(env: Env, name: string): boolean {
  return Boolean((env[name] ?? "").trim())
}

export type ProviderEnvStatus = { enabled: boolean; missing: string[]; partial: boolean }

/** enabled = every variable set. partial = some but not all (a misconfiguration worth a warning). */
export function providerEnvStatus(provider: SocialProvider, env: Env = process.env): ProviderEnvStatus {
  const missing = REQUIRED[provider].filter((name) => !present(env, name))
  return {
    enabled: missing.length === 0,
    missing,
    partial: missing.length > 0 && missing.length < REQUIRED[provider].length,
  }
}

export function enabledSocialProviders(env: Env = process.env): SocialProvider[] {
  return SOCIAL_PROVIDERS.filter((p) => providerEnvStatus(p, env).enabled)
}

type ProviderConfig = { resolve: string; id: string; options?: Record<string, unknown> }

export function socialProviderConfigs(env: Env = process.env): ProviderConfig[] {
  const providers: ProviderConfig[] = []
  if (providerEnvStatus("google", env).enabled) {
    providers.push({
      resolve: "@medusajs/medusa/auth-google",
      id: "google",
      options: {
        clientId: env.GOOGLE_CLIENT_ID!.trim(),
        clientSecret: env.GOOGLE_CLIENT_SECRET!.trim(),
        callbackUrl: env.GOOGLE_CALLBACK_URL!.trim(),
      },
    })
  }
  if (providerEnvStatus("apple", env).enabled) {
    providers.push({
      resolve: "./src/modules/auth-apple",
      id: "apple",
      options: {
        clientId: env.APPLE_CLIENT_ID!.trim(),
        teamId: env.APPLE_TEAM_ID!.trim(),
        keyId: env.APPLE_KEY_ID!.trim(),
        privateKey: env.APPLE_PRIVATE_KEY!,
        callbackUrl: env.APPLE_CALLBACK_URL!.trim(),
      },
    })
  }
  return providers
}

/**
 * The Auth module override for medusa-config.ts, or null when no social provider is configured
 * (the framework default, emailpass only, then stays untouched). The default MFA options are
 * merged in by Medusa's defineConfig, so only the providers are listed here.
 */
export function buildAuthModule(env: Env = process.env) {
  for (const provider of SOCIAL_PROVIDERS) {
    const status = providerEnvStatus(provider, env)
    if (status.partial) {
      console.warn(
        `[social-auth] ${provider} sign-in stays OFF: set ${status.missing.join(", ")} as well to enable it.`
      )
    }
  }
  const social = socialProviderConfigs(env)
  if (!social.length) {
    return null
  }
  return {
    resolve: "@medusajs/medusa/auth",
    dependencies: [Modules.CACHE, ContainerRegistrationKeys.LOGGER],
    options: {
      providers: [{ resolve: "@medusajs/medusa/auth-emailpass", id: "emailpass" }, ...social],
    },
  }
}

/**
 * Which providers each actor may use. Only applied when a social provider is on: customers may use
 * emailpass plus the enabled social providers, staff (user actor) stay on emailpass only, so a Google
 * or Apple identity can never be turned into an admin sign-in.
 */
export function buildAuthMethodsPerActor(env: Env = process.env): Record<string, string[]> | undefined {
  const social = enabledSocialProviders(env)
  if (!social.length) {
    return undefined
  }
  return { user: ["emailpass"], customer: ["emailpass", ...social] }
}
