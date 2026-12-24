import { Module } from "@medusajs/framework/utils"
import SmartSearchModuleService from "./service"

export const SMART_SEARCH_MODULE = "smartSearch"

export default Module(SMART_SEARCH_MODULE, {
  service: SmartSearchModuleService,
})
