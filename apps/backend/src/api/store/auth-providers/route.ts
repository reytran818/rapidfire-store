import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { SOCIAL_PROVIDERS } from "../../../lib/social-auth/config"

// GET /store/auth-providers
// Which social sign-in buttons the storefront may show. A provider counts as enabled only when it is
// actually registered in the Auth module (its credentials are set) AND customers may use it.
// Public and secret-free: it returns booleans only.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const auth = req.scope.resolve(Modules.AUTH) as { listAuthProviders: () => Promise<Array<{ id: string }>> }
  const registered = new Set((await auth.listAuthProviders()).map((p) => p.id))
  const providers = Object.fromEntries(SOCIAL_PROVIDERS.map((p) => [p, registered.has(p)]))
  res.setHeader("Cache-Control", "public, max-age=60")
  res.json({ providers })
}
