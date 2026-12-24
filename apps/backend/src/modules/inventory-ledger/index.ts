import { Module } from "@medusajs/framework/utils"
import InventoryLedgerModuleService from "./service"

// Inventory movement ledger and restock-file imports (lane: inventory + reports).
export const INVENTORY_LEDGER_MODULE = "inventoryLedger"

export default Module(INVENTORY_LEDGER_MODULE, {
  service: InventoryLedgerModuleService,
})
