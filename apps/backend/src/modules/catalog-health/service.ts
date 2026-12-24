import { MedusaService } from "@medusajs/framework/utils"
import CatalogHealthSnapshot from "./models/catalog-health-snapshot"

class CatalogHealthModuleService extends MedusaService({ CatalogHealthSnapshot }) {}

export default CatalogHealthModuleService
