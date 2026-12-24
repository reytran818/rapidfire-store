import { ExecArgs } from "@medusajs/framework/types"
import { bootstrapStore } from "../lib/store-bootstrap"

// Runs the same idempotent bootstrap as the initial-data-seed migration script
// (store, USD, US region + tax region, "Rapidfire Warehouse", default sales
// channel, publishable key). Only needed when that migration script did not run
// (`medusa db:migrate --skip-scripts`) or a database was restored without it:
// a migration script that is recorded as done never runs again. Safe to repeat.
//
// Run: npx medusa exec ./src/scripts/bootstrap-store.ts
export default async function bootstrapStoreScript({ container }: ExecArgs) {
  await bootstrapStore(container)
}
