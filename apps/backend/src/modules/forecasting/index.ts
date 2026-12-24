import { Module } from "@medusajs/framework/utils"
import ForecastingModuleService from "./service"

export const FORECASTING_MODULE = "forecasting"

export default Module(FORECASTING_MODULE, {
  service: ForecastingModuleService,
})
