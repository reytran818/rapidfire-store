import { Module } from "@medusajs/framework/utils"
import EmailLifecycleModuleService from "./service"

export const EMAIL_LIFECYCLE_MODULE = "emailLifecycle"

export default Module(EMAIL_LIFECYCLE_MODULE, {
  service: EmailLifecycleModuleService,
})
