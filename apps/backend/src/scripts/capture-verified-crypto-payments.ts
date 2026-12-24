import type { ExecArgs } from "@medusajs/framework/types"
import { sweepCryptoCaptures } from "../modules/crypto-payment/lib/capture-container"

// Backfill: captures every verified, uncaptured crypto payment on an open order, however old.
//   npx medusa exec ./src/scripts/capture-verified-crypto-payments.ts              dry run: counts only
//   npx medusa exec ./src/scripts/capture-verified-crypto-payments.ts -- --confirm  captures (take a pg_dump first)
//   add --limit=500 to cap the batch (default 5000)
export default async function captureVerifiedCryptoPaymentsScript({ container, args }: ExecArgs) {
  const argv = [...(args ?? []), ...process.argv.slice(2)]
  const confirm = argv.includes("--confirm")
  const limit = Number(argv.find((a) => a.startsWith("--limit="))?.split("=")[1] ?? 5000)
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("--limit must be a positive whole number")
  }

  const summary = await sweepCryptoCaptures(container, { limit, dryRun: !confirm })
  console.log(
    `[crypto-capture] ${summary.dry_run ? "DRY RUN" : "DONE"}: candidates=${summary.candidates} due=${summary.due} ` +
      `captured=${summary.captured} already_captured=${summary.already_captured} failed=${summary.failed}`
  )
  if (summary.dry_run) {
    console.log("Dry run. Add --confirm to capture the due payments.")
  }
}
