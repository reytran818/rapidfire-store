import { Module } from "@medusajs/framework/utils"
import ListingAssistantModuleService from "./service"

// AI listing assistant (photos -> draft listing). Holds only the generation
// log; products are written through Medusa's product workflows.
export const LISTING_ASSISTANT_MODULE = "listingAssistant"

export default Module(LISTING_ASSISTANT_MODULE, {
  service: ListingAssistantModuleService,
})
