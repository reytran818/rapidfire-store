import { Module } from "@medusajs/framework/utils"
import ShippingAccountModuleService from "./service"

export const SHIPPING_ACCOUNT_MODULE = "shippingAccount"

export default Module(SHIPPING_ACCOUNT_MODULE, {
  service: ShippingAccountModuleService,
})
