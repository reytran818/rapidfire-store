import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { ConfigModule } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"

/** Explicit inventory for staff creation outside the /admin role gate. Core middleware authenticates the token. */
export function staffCreationAuthentication(path: string) {
  const provider = /^\/auth\/([^/]+)\/user$/.exec(path)?.[1]
  if (!provider && path !== "/cloud/auth/users") return null
  return { actor: "user", methods: provider ? ["bearer"] : ["session", "bearer"], allowUnregistered: true, provider: provider ?? "cloud" }
}

/** Preserve the native provider allowlist, including the cloud compatibility entrypoint. */
export async function staffCreationProviderGate(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction): Promise<void> {
  const path = (req.originalUrl ?? req.url).split("?")[0].replace(/\/$/, "")
  const requirement = staffCreationAuthentication(path)
  const config = req.scope.resolve<ConfigModule>(ContainerRegistrationKeys.CONFIG_MODULE)
  const allowed = config.projectConfig.http.authMethodsPerActor?.user
  if (!requirement || (allowed && !allowed.includes(requirement.provider))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `The actor type user is not allowed to use the auth provider ${requirement?.provider ?? "unknown"}`)
  }
  next()
}
