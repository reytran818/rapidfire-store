import { MedusaService } from "@medusajs/framework/utils"
import ListingGeneration from "./models/listing-generation"

class ListingAssistantModuleService extends MedusaService({
  ListingGeneration,
}) {}

export default ListingAssistantModuleService
