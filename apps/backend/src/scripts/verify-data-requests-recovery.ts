import type { ExecArgs } from "@medusajs/framework/types"
import { randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync } from "node:fs"
import { join } from "node:path"
import { strict as assert } from "node:assert"
import { allRows, loadSnapshot, performDeletion } from "../lib/data-requests/engine"
import { allowErasureWrites } from "../lib/data-requests/writer-guard"
import { importRowIsErased } from "../lib/data-requests/erasure-state"
import { laneBackupEnv } from "../lib/data-requests/fixture-backup"
import { exportBundle, anonymisedReference } from "../lib/data-requests/privacy"
import { blockErasedCustomer } from "../lib/data-requests/routes"

// Synthetic fixtures on this lane's catalog-only clone. No server, provider, import or email is invoked.
// Refuses any preexisting subject data by count, without reading or logging a personal value.
export default async function verifyDataRequestsRecovery({ container }: ExecArgs) {
  const config = container.resolve<any>("configModule")
  const database = new URL(config.projectConfig.databaseUrl)
  if (database.pathname !== "/rl_data_requests_ccpa_3" || database.hostname !== "127.0.0.1" || database.port !== "5432") throw new Error("Refusing fixtures outside the lane database")
  if (process.env.EMAIL_PROVIDER !== "none") throw new Error("Runtime fixtures require email sending disabled")
  for (const [module, entity] of [["customer", "Customers"], ["order", "Orders"], ["cart", "Carts"], ["affiliate", "Affiliates"], ["staff", "StaffNotes"]]) {
    const [, count] = await container.resolve<any>(module)[`listAndCount${entity}`]({}, { take: 1, withDeleted: true })
    if (count) throw new Error(`Unexpected records in ${entity}; stopped without reading values`)
  }
  const out = process.env.LANE_OUT
  if (!out) throw new Error("Lane output directory required")
  try {
    const backup = join(out, "catalog-only-before-recovery.dump")
    execFileSync("pg_dump", ["-Fc", "-f", backup], { env: { ...process.env, ...laneBackupEnv(config.projectConfig.databaseUrl) }, stdio: ["ignore", "ignore", "pipe"] })
    chmodSync(backup, 0o600)
  } catch { throw new Error("Lane database backup failed; no fixtures created") }
  const customer = container.resolve<any>("customer")
  const affiliate = container.resolve<any>("affiliate")
  const staff = container.resolve<any>("staff")
  const lifecycle = container.resolve<any>("emailLifecycle")
  const loyalty = container.resolve<any>("loyalty")
  const suffix = randomBytes(8).toString("hex")
  const email = `recovery-${suffix}@example.com`
  const created: Record<string, string[]> = {}
  const save = (entity: string, row: any) => { (created[entity] ??= []).push(row.id); return row }
  const suppressionBefore = new Set((await allRows(container, "emailLifecycle", "EmailSuppressions", {})).map((row) => row.id))
  const originalUpdate = affiliate.updateAffiliatePayouts
  let passed = false
  let stage = "fixture creation"
  try {
    const first = save("Customers", await customer.createCustomers({ email, has_account: true, first_name: "Sample" }))
    const second = save("Customers", await customer.createCustomers({ email, has_account: false, first_name: "Sample" }))
    save("LoyaltyAccounts", await loyalty.createLoyaltyAccounts({ customer_id: first.id, legacy_user_id: `legacy_${suffix}`, store_credit_cents: 0 }))
    const application = save("Affiliates", await affiliate.createAffiliates({ email, name: "Sample application", source: "application", applicant_message: "Sample application text" }))
    const payout = save("AffiliatePayouts", await affiliate.createAffiliatePayouts({ affiliate_id: application.id, amount: 1, currency_code: "usd", method: "sample", paid_on: new Date(), reference: "Sample reference", note: "Sample private note" }))
    stage = "initial inventory"
    const snapshot = await loadSnapshot(container, { customer_id: first.id })
    assert.equal(snapshot.affiliates.length, 1)
    assert.equal(snapshot.affiliate_payouts.length, 1)
    assert.equal(JSON.stringify(exportBundle(snapshot)).includes("Sample private note"), false)
    let injected = true
    affiliate.updateAffiliatePayouts = async (...args: any[]) => {
      if (injected) { injected = false; throw new Error("Synthetic erasure interruption") }
      return originalUpdate.apply(affiliate, args)
    }
    const reference = anonymisedReference(first.id, "runtime-fixture-secret")
    stage = "partial erasure"
    await assert.rejects(() => performDeletion(container, snapshot, reference), /Synthetic erasure interruption/)
    affiliate.updateAffiliatePayouts = originalUpdate
    stage = "recovery inventory"
    const retry = await loadSnapshot(container, { customer_id: first.id })
    assert.equal(retry.affiliate_payouts[0].id, payout.id)
    stage = "retry completion"
    await performDeletion(container, retry, reference)
    assert.equal((await affiliate.retrieveAffiliatePayout(payout.id)).note, null)
    assert.equal((await affiliate.retrieveAffiliate(application.id)).applicant_message, null)
    await performDeletion(container, { customer: [second] }, anonymisedReference(second.id, "runtime-fixture-secret"))
    stage = "durable access denial"
    for (const id of [first.id, second.id]) {
      let denied = false
      await blockErasedCustomer({ scope: container, auth_context: { actor_type: "customer", actor_id: id } } as never, {} as never, ((error: Error) => { denied = !!error }) as never)
      assert.equal(denied, true)
    }
    stage = "installed writer boundary"
    await assert.rejects(() => staff.createStaffNotes({ target_type: "customer", target_id: first.id, body: "Sample private note", kind: "manual" }), /removed/)
    stage = "import tombstones"
    assert.equal(await importRowIsErased(container, { legacy_user_id: `legacy_${suffix}`, email: `different-${suffix}@example.com` }), true)
    assert.equal(await importRowIsErased(container, { email }), true)
    passed = true
  } catch {
    throw new Error(`Data request recovery runtime check failed at ${stage}; no fixture values logged`)
  } finally {
    affiliate.updateAffiliatePayouts = originalUpdate
    await allowErasureWrites(async () => {
      for (const [service, entity] of [[affiliate, "AffiliatePayouts"], [affiliate, "Affiliates"], [loyalty, "LoyaltyAccounts"], [customer, "Customers"]] as Array<[any, string]>) {
        if (created[entity]?.length) await service[`delete${entity}`](created[entity])
      }
      const added = (await allRows(container, "emailLifecycle", "EmailSuppressions", {})).filter((row) => !suppressionBefore.has(row.id))
      if (added.length) await lifecycle.deleteEmailSuppressions(added.map((row) => row.id))
    })
    for (const [module, entity] of [["customer", "Customers"], ["affiliate", "Affiliates"], ["staff", "StaffNotes"]]) {
      const [, count] = await container.resolve<any>(module)[`listAndCount${entity}`]({}, { take: 1, withDeleted: true })
      assert.equal(count, 0, `${entity}: fixture cleanup incomplete`)
    }
    console.log(`DATA REQUEST RECOVERY RUNTIME ${passed ? "GREEN" : "RED"}; synthetic rows and tombstones removed`)
  }
}
