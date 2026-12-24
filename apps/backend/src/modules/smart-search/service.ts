import { MedusaService } from "@medusajs/framework/utils"
import SmartSearchBudget from "./models/smart-search-budget"
import SmartSearchDoc from "./models/smart-search-doc"

// Exists so the module's migration runs with `medusa db:migrate`. Searching goes
// through src/lib/search, which reads the table directly for speed.
class SmartSearchModuleService extends MedusaService({ SmartSearchDoc, SmartSearchBudget }) {}

export default SmartSearchModuleService
