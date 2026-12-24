import { Module } from "@medusajs/framework/utils"
import CryptoLedgerModuleService from "./service"

export const CRYPTO_LEDGER_MODULE = "cryptoLedger"

export default Module(CRYPTO_LEDGER_MODULE, {
  service: CryptoLedgerModuleService,
})
