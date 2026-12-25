import fs from "fs"
import path from "path"
import middlewares from "../middlewares"
import {
  denyDetachedFulfillment,
  denyFulfillmentWorkflowRun,
  FULFILLMENT_WORKFLOW_IDS,
  requirePaidBeforeFulfillment,
  requirePaidBeforeShipment,
} from "../../modules/cashapp-payment/lib/fulfillment-guard"

// Every HTTP route that creates a fulfillment or a shipment, or marks one delivered, must sit behind a payment
// guard. The routes are read from the INSTALLED Medusa (and the plugin and this project), so a Medusa upgrade
// that adds one fails here until it is guarded or listed with a reason.

const SYMBOLS = [
  "createOrderFulfillmentWorkflow",
  "createOrderShipmentWorkflow",
  "createFulfillmentWorkflow",
  "createShipmentWorkflow",
  "updateFulfillmentWorkflow",
  "markOrderFulfillmentAsDeliveredWorkflow",
  "markFulfillmentAsDeliveredWorkflow",
  "createReturnFulfillmentWorkflow",
]
const symbolPattern = new RegExp(`\\b(${SYMBOLS.join("|")})\\b`)

type Guard = unknown
// route key -> the middleware that must be registered for it
const EXPECTED: Record<string, Guard> = {
  "POST /admin/orders/:id/fulfillments": requirePaidBeforeFulfillment,
  "POST /admin/orders/:id/fulfillments/:fulfillment_id/shipments": requirePaidBeforeFulfillment,
  "POST /admin/orders/:id/fulfillments/:fulfillment_id/mark-as-delivered": requirePaidBeforeFulfillment,
  "POST /admin/fulfillments/:id/shipment": requirePaidBeforeShipment,
  "POST /admin/fulfillments": denyDetachedFulfillment,
  "POST /admin/workflows-executions/:workflow_id/run": denyFulfillmentWorkflowRun,
}
// Routes that match a symbol but need no payment guard, with the reason. Empty on purpose.
const EXEMPT: Record<string, string> = {}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function routeKey(apiRoot: string, file: string, method: string): string {
  const rel = path.relative(apiRoot, path.dirname(file)).split(path.sep).join("/")
  return `${method} /${rel.replace(/\[([^\]]+)\]/g, ":$1")}`
}

function methodsOf(source: string): string[] {
  return ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) =>
    new RegExp(`exports\\.${m}\\b|export (async )?function ${m}\\b|export const ${m}\\b`).test(source)
  )
}

const medusaApi = path.join(path.dirname(require.resolve("@medusajs/medusa/package.json")), "dist", "api")

describe("every fulfillment and shipment route is guarded", () => {
  it("finds the same routes in the installed Medusa as the guarded list", () => {
    const found = new Set<string>()
    for (const file of walk(medusaApi)) {
      if (!/route\.js$/.test(file)) continue
      const source = fs.readFileSync(file, "utf8")
      const startsWorkflowsByName = /\.run\(\s*workflow_id\b/.test(source)
      if (!symbolPattern.test(source) && !startsWorkflowsByName) continue
      for (const method of methodsOf(source)) {
        found.add(routeKey(medusaApi, file, method))
      }
    }
    const unguarded = [...found].filter((key) => !(key in EXPECTED) && !(key in EXEMPT))
    expect(unguarded).toEqual([])
    const missing = Object.keys(EXPECTED).filter((key) => !found.has(key))
    expect(missing).toEqual([])
  })

  it("registers the matching guard for each of those routes in src/api/middlewares.ts", () => {
    const routes = (
      middlewares as unknown as {
        routes: Array<{ methods?: string[]; matcher: string | RegExp; middlewares?: unknown[] }>
      }
    ).routes
    expect(Array.isArray(routes)).toBe(true)
    for (const [key, guard] of Object.entries(EXPECTED)) {
      const [method, matcher] = key.split(" ")
      const hit = routes.find((r) => r.matcher === matcher && (r.methods ?? []).includes(method))
      expect(hit?.middlewares ?? [`no middleware for ${key}`]).toContain(guard)
    }
  })

  it("denies every fulfillment workflow id that exists in the installed core flows", () => {
    const flows = path.join(path.resolve(path.dirname(require.resolve("@medusajs/medusa/package.json")), "..", "core-flows"), "dist")
    const ids = new Set<string>()
    for (const file of walk(flows)) {
      if (!file.endsWith(".js")) continue
      const source = fs.readFileSync(file, "utf8")
      for (const m of source.matchAll(/exports\.[A-Za-z]+WorkflowId = "([a-z0-9-]+)"/g)) {
        if (/(fulfillment|shipment)/.test(m[1]) && !/(cancel|provider|zone|shipping-|-set)/.test(m[1])) ids.add(m[1])
      }
    }
    // return fulfillments are ordered by the return flow, not an outbound shipment
    ids.delete("create-return-fulfillment-workflow")
    expect([...ids].sort()).toEqual([...FULFILLMENT_WORKFLOW_IDS].sort())
  })

  it("only calls the fulfillment workflows from project code that applies the payment check", () => {
    const srcRoot = path.join(__dirname, "..", "..")
    const offenders: string[] = []
    let seen = 0
    for (const file of walk(srcRoot)) {
      if (!/\.ts$/.test(file) || /__tests__|\.spec\.ts$/.test(file)) continue
      const source = fs.readFileSync(file, "utf8")
      const calls =
        /\b(createOrderFulfillmentWorkflow|createOrderShipmentWorkflow|createShipmentWorkflow|createFulfillmentWorkflow|markOrderFulfillmentAsDeliveredWorkflow)\(/.test(
          source
        )
      const wrapsCore = /@medusajs\/medusa\/api\/admin\/.*(fulfillments|shipments)/.test(source)
      if (!calls && !wrapsCore) continue
      seen++
      if (!/\bassertPaidForFulfillment\b/.test(source)) offenders.push(path.relative(srcRoot, file))
    }
    expect(seen).toBeGreaterThanOrEqual(3)
    expect(offenders).toEqual([])
  })

  it("keeps the plugin's own workflow calls inside its financial guards", () => {
    let pluginSrc: string
    try {
      pluginSrc = path.join(path.dirname(require.resolve("@octopay/medusa/package.json")), ".medusa", "server", "src")
    } catch {
      return
    }
    if (!fs.existsSync(pluginSrc)) return
    // A call `(0, core_flows_1.createOrderFulfillmentWorkflow)(` or a reference passed on (plugin 0.9.0 wraps the
    // workflows as steps in workflows/octopay-direct-stages.js, which the call pattern alone did not see).
    const users = walk(pluginSrc)
      .filter((f) => f.endsWith(".js"))
      .filter((f) => /\b(createOrderFulfillmentWorkflow|createOrderShipmentWorkflow)\)?\(|\bcore_flows_1\.(createOrderFulfillmentWorkflow|createOrderShipmentWorkflow)\b/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(pluginSrc, f))
      .sort()
    // Each file below was reviewed for plugin 0.9.0 (lane plugin-latest). All but lib/guards.js are byte-identical in
    // 0.9.4, and its change was read (lane golive-1225): the same checks in shared functions, plus an optional host rule
    // between them that this store does not pass; the checks run again after it. 0.9.6 (lane plugin-096) leaves
    // workflows/octopay-direct-stages.js as it is and adds only the optional order lock (nothing without its setting)
    // and, for sub-stores, who entered a tracking number to the other two. A new file needs review.
    // - lib/guards.js asserts the source order's payment readiness before each call.
    // - lib/forwarded-shipments.js (sub-store forwarding, OFF here) refuses unless the purchase is completed and a fresh
    //   OctoPay read shows the payment captured in full, under the purchase and cart locks.
    // - workflows/octopay-direct-stages.js runs the plugin's direct OctoPay order fulfil, ship and cancel. It checks the
    //   plugin's own capture evidence, NOT this project's requirePaidBeforeFulfillment: for an order mapped to an
    //   OctoPay purchase the plugin's "/admin/orders/*" middleware answers POST /admin/orders/:id/fulfillments and
    //   .../shipments itself, before the guards in src/api/middlewares.ts run. Open owner item in DECISIONS.md
    //   ("OctoSwitch plugin 0.9.0 replaces 0.5.2", unchanged up to 0.9.6 with the options this store passes); card payments
    //   must not go live until it is closed.
    expect(users).toEqual(["lib/forwarded-shipments.js", "lib/guards.js", "workflows/octopay-direct-stages.js"])
  })
})
