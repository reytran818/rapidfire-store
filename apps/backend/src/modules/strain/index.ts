import { Module } from "@medusajs/framework/utils"
import StrainModuleService from "./service"

export const STRAIN_MODULE = "strain"

export default Module(STRAIN_MODULE, {
  service: StrainModuleService,
})
