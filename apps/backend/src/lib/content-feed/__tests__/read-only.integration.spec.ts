import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { EventEmitter } from "node:events"
import { chmodSync } from "node:fs"
import { join } from "node:path"
import type { ExecArgs, IApiKeyModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { POST } from "../../../api/admin/content/compliance-check/route"
import { dbOf, warehouseId } from "../../inventory/settle"
import { rowsOf } from "../../inventory/ledger-store"
import { staffGate } from "../../staff/gate"
import { staffService } from "../../staff/service"
import { loadContentFeed } from "../load"
import type { PostScreening } from "../post-check"

// Run with medusa exec, not Jest: this uses the provisioned catalog and real module repositories.
// No HTTP listener, customer data, provider call or catalog mutation is needed. The response transport is
// in-process and deliberately emits no finish event, so no immutable HTTP audit fixture is created.
export default async function checkContentReadOnly({ container }: ExecArgs) {
  const config = container.resolve("configModule") as { projectConfig: { databaseUrl: string } }
  const database = new URL(config.projectConfig.databaseUrl)
  assert.equal(database.hostname, "127.0.0.1")
  assert.equal(database.port, "5432")
  assert.equal(database.pathname, "/rl_audit_gaps_content_4")
  assert.equal(process.env.EMAIL_PROVIDER, "none")
  const db = dbOf(container)
  for (const table of ["customer", "order", "cart", "user", "auth_identity", "provider_identity"]) {
    const [row] = rowsOf(await db.raw(`select count(*)::int as count from "${table}"`))
    assert.equal(row.count, 0, `Unexpected records in ${table}; stop without reading values`)
  }
  assert.ok(await warehouseId(db), "A catalog warehouse is required to exercise stock and ledger readers")
  const out = process.env.LANE_OUT
  assert.ok(out, "Lane output directory required")
  const backup = join(out, `before-content-read-only-${Date.now()}.dump`)
  try {
    execFileSync("pg_dump", ["-Fc", "-f", backup], {
      env: { ...process.env, PGHOST: database.hostname, PGHOSTADDR: database.hostname, PGPORT: database.port,
        PGDATABASE: database.pathname.slice(1), PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password) },
      stdio: ["ignore", "ignore", "pipe"],
    })
    chmodSync(backup, 0o600)
  } catch { throw new Error("Lane backup failed; no fixture created") }

  const keys = container.resolve<IApiKeyModuleService>(Modules.API_KEY)
  const staff = staffService(container)
  let keyId: string | undefined
  let roleId: string | undefined
  try {
    keyId = (await keys.createApiKeys({ title: "Content read-only regression", type: "secret", created_by: "content-regression" })).id
    roleId = (await staff.createStaffApiKeyRoles({ api_key_id: keyId, role: "content", assigned_by: "content-regression" })).id
    // Select only an id through SQL so the first query.graph/loadProducts call happens under
    // the real gate. Warming the loader before admission could conceal a cold-read transaction.
    const [selected] = rowsOf(await db.raw(`select p.id from product p
      where p.status = 'published' and p.deleted_at is null
        and exists (select 1 from product_variant v where v.product_id = p.id and v.deleted_at is null)
      order by p.handle asc limit 1`))
    assert.ok(selected?.id, "A published catalog product with variants is required")
    const productId = selected.id as string

    async function gated(action: (req: Parameters<typeof POST>[0], res: Parameters<typeof POST>[1]) => Promise<unknown>) {
      let called = false
      let payload: { screening: PostScreening } | undefined
      const res = Object.assign(new EventEmitter(), {
        locals: {}, statusCode: 200, end: () => undefined,
        json: (body: { screening: PostScreening }) => { payload = body },
      }) as unknown as Parameters<typeof POST>[1]
      const req = {
        method: "POST", url: "/admin/content/compliance-check", originalUrl: "/admin/content/compliance-check",
        scope: container, headers: {}, socket: {}, auth_context: { actor_id: keyId, actor_type: "api-key" },
        body: { text: "Catalog format.", product_id: productId },
      } as unknown as Parameters<typeof POST>[0]
      // Express does not await next(), so preserve the real handler promise explicitly. Its async
      // work starts inside the gate's AsyncLocalStorage context, just as it does in the HTTP stack.
      let result: Promise<unknown> | undefined
      await staffGate(req, res, (error?: unknown) => {
        called = true
        result = error ? Promise.reject(error) : action(req, res)
        void result.catch(() => undefined)
      })
      assert.equal(called, true)
      await result
      return payload
    }

    // Negative control: prove that the real gate's content-role authorization survives async work
    // and reaches the real native repository. No write callback is admitted; its transaction rolls back.
    const native = container.resolve(Modules.PRODUCT) as unknown as {
      baseRepository_: { transaction(action: () => Promise<void>): Promise<void> }
    }
    let admitted = false
    await assert.rejects(() => gated(async () => {
      await Promise.resolve()
      await native.baseRepository_.transaction(async () => { admitted = true })
    }), (error: { type?: string }) => error.type === "forbidden")
    assert.equal(admitted, false)

    const payload = await gated(POST)
    assert.deepEqual(payload?.screening, { blocked: false, flagged: false, violations: [] })
    await gated(async (req) => {
      const page = await loadContentFeed(req.scope, { productId, offset: 0, limit: 1 })
      assert.equal(page.items.length, 1)
      assert.deepEqual(Object.keys(page.items[0].lab), ["coa_backed"])
      assert.ok(page.items[0].sizes.length > 0, "The regression must exercise variant and stock reads")
    })
  } finally {
    if (roleId) await staff.deleteStaffApiKeyRoles(roleId)
    if (keyId) {
      await keys.revoke(keyId, { revoked_by: "content-regression" })
      await keys.deleteApiKeys(keyId)
    }
    if (roleId) assert.equal((await staff.listStaffApiKeyRoles({ id: roleId }, { withDeleted: true })).length, 0)
    if (keyId) assert.equal((await keys.listApiKeys({ id: keyId }, { withDeleted: true })).length, 0)
  }
  console.log("CONTENT READ-ONLY GREEN: real staff gate + cold product/COA/stock readers; native transaction refused; fixtures removed")
}
