import { MedusaService } from "@medusajs/framework/utils"
import { installCertifiedWriters } from "../../lib/lab-data/certified-writers"
import CoaExtraction from "./models/coa-extraction"
import LabImport from "./models/lab-import"
import StrainProfile from "./models/strain-profile"

class StrainModuleService extends MedusaService({
  StrainProfile,
  LabImport,
  CoaExtraction,
}) {
  constructor(...args: any[]) {
    super(...(args as [never]))
    // Every strain-profile write goes through the generated create and update methods (lab apply and undo, import
    // rollback, catalog sync), so `lab_certified` always matches the stored certificate facts. Medusa's generated
    // methods are instance properties, so they are wrapped after construction (see certified-writers.ts).
    installCertifiedWriters(this as unknown as Parameters<typeof installCertifiedWriters>[0])
  }
}

export default StrainModuleService
