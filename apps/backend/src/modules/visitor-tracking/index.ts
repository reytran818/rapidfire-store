import { Module } from "@medusajs/framework/utils"
import VisitorTrackingModuleService from "./service"

export const VISITOR_TRACKING_MODULE = "visitorTracking"

export default Module(VISITOR_TRACKING_MODULE, {
  service: VisitorTrackingModuleService,
})
