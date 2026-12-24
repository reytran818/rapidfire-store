import { Module } from "@medusajs/framework/utils"
import StorefrontRevalidationModuleService from "./service"

export const STOREFRONT_REVALIDATION_MODULE = "storefront_revalidation"
export default Module(STOREFRONT_REVALIDATION_MODULE, { service: StorefrontRevalidationModuleService })
