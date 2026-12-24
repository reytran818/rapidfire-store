import { container } from "@medusajs/framework"
import { MedusaService } from "@medusajs/framework/utils"
import startStorefrontRevalidation, { configureDeliveryQueue } from "../../lib/storefront-revalidation/start"

class StorefrontRevalidationModuleService extends MedusaService({}) {
  constructor(moduleContainer: Record<string, unknown>) {
    super(moduleContainer)
    // Register persistence before event workers can start; delivery needs the ready application query.
    configureDeliveryQueue(container)
  }

  // Application-level loaders are not loaded by Medusa 2. Use the registered module lifecycle.
  __hooks = {
    onApplicationStart: () => startStorefrontRevalidation(container),
  }
}

export default StorefrontRevalidationModuleService
