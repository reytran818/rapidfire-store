import { container as applicationContainer } from "@medusajs/framework"
import { installErasureWriteGuards, LOCK_LEASE_SECONDS, MAIL_KEYS, PAYMENT_KEYS } from "../../lib/data-requests/writer-guard"
import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { Modules } from "@medusajs/framework/utils"
import { valueDigest } from "../../lib/staff/audit"
import { suppressionHash } from "../../lib/email/suppression-hash"
import { DataRequestError, deletionBlockers, loadSnapshot, performDeletion, requestSettings, type Scope } from "../../lib/data-requests/engine"
import { anonymisedReference, bundleCsv, exportBundle, previewDigest, signPreview, verifyPreview } from "../../lib/data-requests/privacy"

// Workflow discovery runs after module boot and before HTTP/jobs start. Register the service boundary
// here for server and worker processes; application-level src/loaders is not a Medusa v2 entry point.
installErasureWriteGuards(applicationContainer)

export type DataRequestInput = {
  actor_id: string
  customer_id?: string
  email?: string
  action: "preview" | "export" | "delete"
  format?: "json" | "csv"
  verification_reference?: string
  preview_token?: string
}

export async function auditRequest(scope: Scope, input: DataRequestInput, target: string | null, outcome: string, counts: Record<string, number> = {}) {
  try {
    return await scope.resolve("staff").createStaffAuditEntries({
      actor_id: input.actor_id,
      action: `data_request.${input.action}`,
      outcome,
      source: "explicit",
      target_type: "customer",
      target_id: target,
      summary: `Data request ${outcome}`,
      changes: { counts, verification_digest: input.verification_reference ? valueDigest(input.verification_reference) : null },
    })
  } catch {
    throw new DataRequestError("Staff audit unavailable; no data request can proceed")
  }
}

export async function processDataRequest(scope: Scope, input: DataRequestInput) {
  let target: string | null = null
  try {
    if (!input.actor_id || !["preview", "export", "delete"].includes(input.action)) throw new DataRequestError("Invalid data request")
    if (input.action !== "preview") {
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(input.verification_reference ?? "")) throw new DataRequestError("Record the approved identity-verification case reference first; do not enter personal data")
      const settings = requestSettings()
      if (input.action === "export" && !settings.export_enabled) throw new DataRequestError("Export is off until the owner confirms requester verification policy")
      if (input.action === "delete" && !settings.deletion_enabled) throw new DataRequestError("Deletion is off until the owner confirms retention and requester verification policy")
    }
    const snapshot = await loadSnapshot(scope, input)
    target = snapshot.customer[0].id
    const counts = Object.fromEntries(Object.entries(snapshot).map(([section, rows]) => [section, rows.length]))
    const blockers = deletionBlockers(snapshot)
    const secret = scope.resolve("configModule").projectConfig.http.jwtSecret
    if (!secret) throw new DataRequestError("Data request signing configuration unavailable")
    const binding = { actor: input.actor_id, customer: target!, digest: previewDigest(snapshot) }
    if (input.action === "preview") {
      await auditRequest(scope, input, target, "ok", counts)
      return {
        action: "preview" as const,
        customer_id: target!,
        counts,
        blockers,
        settings: requestSettings(),
        expires_in_seconds: 900,
        preview_token: signPreview({ ...binding, expires: Date.now() + 900_000 }, secret),
      }
    }
    if (input.action === "export") {
      const bundle = exportBundle(snapshot)
      const content = input.format === "csv" ? bundleCsv(bundle) : JSON.stringify(bundle, null, 2)
      // Successful audit persistence is required before personal data leaves the server.
      await auditRequest(scope, input, target, "ok", counts)
      return { action: "export" as const, content, format: input.format ?? "json" }
    }
    if (!verifyPreview(input.preview_token ?? "", binding, secret)) throw new DataRequestError("Dry run expired or data changed; run a fresh preview")
    if (blockers.length) throw new DataRequestError("Deletion blocked; review the dry-run blockers")
    await auditRequest(scope, input, target, "started", counts)
    await performDeletion(scope, snapshot, anonymisedReference(target!, secret))
    await auditRequest(scope, input, target, "ok", counts)
    return { action: "delete" as const, counts }
  } catch (error) {
    // A partially applied erasure remains blocked from sign-in and email; rerun the inventory by customer id.
    await auditRequest(scope, input, target, "failed")
    if (error instanceof DataRequestError) throw error
    throw new DataRequestError("Data request failed; review the audit and run a fresh preview before retrying")
  }
}

// The account, any guest twin that carries its address (their carts hold `customer-data:<twin id>` in store requests)
// and every cart of the subject.
function subjectKeysOf(snapshot: Record<string, any[]>): string[] {
  const customers = new Set<string>([snapshot.customer[0].id as string])
  for (const row of [...(snapshot.carts ?? []), ...(snapshot.orders ?? [])]) if (row.customer_id) customers.add(row.customer_id)
  return [...[...customers].map((id) => `customer-data:${id}`), ...(snapshot.carts ?? []).map((cart) => `cart-data:${cart.id}`)].sort()
}

const processDataRequestStep = createStep("process-data-request", async (input: DataRequestInput, { container }) => {
  const lock = container.resolve(Modules.LOCKING)
  // Lock order (shared with store requests and every module writer): subject keys (customer-data, cart-data), then the mail
  // and payment keys (first, so that a mail or a payment under way holds up this request and not the shop), then the global writer boundary
  // ("data-requests"), then recipient keys (email-data). The first inventory resolves the
  // id/email to subject keys without a lock; re-inventory inside the locks binds the preview and erasure to the state after
  // any preceding store write has finished. If a cart appeared meanwhile the keys are widened and the attempt repeats.
  const options = { timeout: 10, expire: LOCK_LEASE_SECONDS }
  const result = await (async () => {
    try {
      let snapshot = await loadSnapshot(container, input)
      for (let attempt = 0; attempt < 5; attempt++) {
        const subjectKeys = subjectKeysOf(snapshot)
        const outcome = await lock.execute(subjectKeys, () => lock.execute([...MAIL_KEYS, ...PAYMENT_KEYS], () => lock.execute("data-requests", async () => {
          const fresh = await loadSnapshot(container, input)
          const freshKeys = subjectKeysOf(fresh)
          if (!freshKeys.every((key) => subjectKeys.includes(key))) return { retry: fresh }
          const email = fresh.customer[0].email
          const run = async () => processDataRequest(container, input)
          return { value: email ? await lock.execute(`email-data:${suppressionHash(email)}`, run, options) : await run() }
        }, options), options), options)
        if ("value" in outcome) return outcome.value
        snapshot = outcome.retry
      }
      throw new DataRequestError("Data request unavailable; run a fresh preview")
    } catch (error) {
      await auditRequest(container, input, null, "failed")
      if (error instanceof DataRequestError) throw error
      throw new DataRequestError("Data request unavailable; run a fresh preview")
    }
  })()
  return new StepResponse(result)
})

// Neither identifiers in the request nor personal export content may enter workflow execution storage.
export const processDataRequestWorkflow = createWorkflow({ name: "process-data-request", store: false }, (input: DataRequestInput) => {
  const result = processDataRequestStep(input)
  return new WorkflowResponse(result)
})
