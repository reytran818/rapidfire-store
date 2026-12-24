import { MedusaService } from "@medusajs/framework/utils"
import CostAverage from "./models/cost-average"
import CostMaterial from "./models/cost-material"
import CostProduction from "./models/cost-production"
import CostReceipt from "./models/cost-receipt"
import CostSaleSnapshot from "./models/cost-sale-snapshot"
import CostSizeProfile from "./models/cost-size-profile"
import DeliveryCostRule from "./models/delivery-cost-rule"
import OperatingCost from "./models/operating-cost"
import OrderDeliveryCost from "./models/order-delivery-cost"

// The tables are written and read with SQL through src/lib/costing/store.ts (so a receipt, its average and the stock
// change commit together); the generated service exists so the module's migration runs with `medusa db:migrate`.
class CostingModuleService extends MedusaService({
  CostAverage,
  CostMaterial,
  CostProduction,
  CostReceipt,
  CostSaleSnapshot,
  CostSizeProfile,
  DeliveryCostRule,
  OperatingCost,
  OrderDeliveryCost,
}) {}

export default CostingModuleService
