import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import { AppleAuthService } from "./service"

// Sign in with Apple auth provider ("apple", customer actor). Registered in medusa-config.ts only when
// the APPLE_* variables are all set (see src/lib/social-auth/config.ts).
export default ModuleProvider(Modules.AUTH, {
  services: [AppleAuthService],
})
