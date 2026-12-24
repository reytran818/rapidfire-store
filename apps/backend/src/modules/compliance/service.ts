import { MedusaService } from "@medusajs/framework/utils"
import ComplianceDate from "./models/compliance-date"

class ComplianceModuleService extends MedusaService({ ComplianceDate }) {}

export default ComplianceModuleService
