import { Module } from "@medusajs/framework/utils"
import CashAppLedgerModuleService from "./service"

export const CASHAPP_LEDGER_MODULE = "cashAppLedger"

export default Module(CASHAPP_LEDGER_MODULE, {
  service: CashAppLedgerModuleService,
})
