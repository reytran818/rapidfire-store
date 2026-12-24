import { MedusaService } from "@medusajs/framework/utils"
import InventoryMovement from "./models/inventory-movement"
import StockImport from "./models/stock-import"

// Storage only. Rules live in src/lib/inventory. The movement ledger is
// append-only: callers use createInventoryMovements; updates and deletes are
// refused by a database trigger even if some code tries.
class InventoryLedgerModuleService extends MedusaService({
  InventoryMovement,
  StockImport,
}) {}

export default InventoryLedgerModuleService
