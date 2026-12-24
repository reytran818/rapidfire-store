import type { MedusaContainer } from "@medusajs/framework/types"
import { bootstrapStore } from "../lib/store-bootstrap"

// Rapid Fire first-boot data for a FRESH database. Medusa runs migration
// scripts once per file name (see `script_migrations`), as part of
// `medusa db:migrate`. This file replaces the starter's demo seed, which created
// a Europe region, EUR and demo products.
//
// Keep this file name: databases where `initial-data-seed.ts` already ran will
// not run it again, and renaming it would make them run it a second time.
// (bootstrapStore is idempotent, so even that would be harmless.)
//
// It creates only: the USD store, the default sales channel, the publishable
// API key, the US region + tax region, and the "Rapidfire Warehouse" stock
// location. Shipping options come from src/scripts/setup-store.ts.
export default async function initialDataSeed({
  container,
}: {
  container: MedusaContainer
}) {
  await bootstrapStore(container)
}
