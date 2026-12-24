import { Module } from "@medusajs/framework/utils"
import CatalogHealthModuleService from "./service"

export const CATALOG_HEALTH_MODULE = "catalogHealth"

export default Module(CATALOG_HEALTH_MODULE, {
  service: CatalogHealthModuleService,
})
