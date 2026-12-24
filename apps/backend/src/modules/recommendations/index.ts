import { Module } from "@medusajs/framework/utils"
import RecommendationsModuleService from "./service"
import { RECOMMENDATIONS_MODULE } from "./constants"

export { RECOMMENDATIONS_MODULE } from "./constants"

export default Module(RECOMMENDATIONS_MODULE, {
  service: RecommendationsModuleService,
})
