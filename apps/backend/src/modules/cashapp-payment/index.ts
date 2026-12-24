import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import CashAppPaymentProviderService from "./service"

export { CASHAPP_PROVIDER_ID, CASHAPP_PROVIDER_IDENTIFIER } from "./lib/session"

export default ModuleProvider(Modules.PAYMENT, {
  services: [CashAppPaymentProviderService],
})
