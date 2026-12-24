import type { MovementRow } from "./ledger"

export const INVENTORY_LEDGER_KEY = "inventoryLedger"

type ListFn = (filters?: Record<string, unknown>, config?: Record<string, unknown>) => Promise<any[]>

/** The generated service of the inventory-ledger module, as far as this code uses it. */
export type InventoryLedgerService = {
  listStockImports: ListFn
  listAndCountStockImports: (filters?: Record<string, unknown>, config?: Record<string, unknown>) => Promise<[any[], number]>
  retrieveStockImport: (id: string) => Promise<any>
  createStockImports: (data: Record<string, unknown>) => Promise<any>
  updateStockImports: (data: Record<string, unknown>) => Promise<any>
}

type Scope = { resolve<T = unknown>(key: string): T }

export function ledgerService(scope: Scope): InventoryLedgerService {
  return scope.resolve<InventoryLedgerService>(INVENTORY_LEDGER_KEY)
}

export type { MovementRow }
