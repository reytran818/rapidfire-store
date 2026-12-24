import { Module } from "@medusajs/framework/utils"
import CostingModuleService from "./service"

// Cost of goods, supplier names, packaging materials, delivery and running costs. STAFF ONLY: nothing in this module
// is linked to a product, order or customer, appears in any store route, email, metadata or tracking payload, and its
// routes are gated by the costs.* permissions (src/lib/staff/route-policy.ts). Logic: src/lib/costing.
export const COSTING_MODULE = "costing"

export default Module(COSTING_MODULE, {
  service: CostingModuleService,
})
