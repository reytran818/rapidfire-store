import type { ExecArgs } from "@medusajs/framework/types"
import { parseClaimArgs, runClaimSender } from "../lib/email/claim-sender"

// Bulk "claim your account" emails for imported customers who have not set a password yet.
//
//   npx medusa exec ./src/scripts/send-claim-emails.ts                      dry run: counts only
//   npx medusa exec ./src/scripts/send-claim-emails.ts -- --dry-run         same, explicit
//   npx medusa exec ./src/scripts/send-claim-emails.ts -- --confirm --limit=25 --delay-ms=2000
//
// The "--" is required: medusa exec rejects unknown options, so flags must come after it.
// Without --confirm nothing is created or sent. With it: at most --limit emails per run
// (default 50), --delay-ms apart (default 2000), only to imported customers whose password
// was never set and who were not invited before (--resend-after-days=N re-invites older
// invites). --only-email=<address> targets one imported, unclaimed address for a smoke test.
// Prints counts only, never addresses. Do NOT run with --confirm until the email provider,
// verified sending domain and EMAIL_FROM are in place (see CLAUDE.md "Email").
export default async function sendClaimEmails({ container, args }: ExecArgs) {
  const argv = [...(args ?? []), ...process.argv.slice(2)]
  await runClaimSender(container, parseClaimArgs(argv))
}
