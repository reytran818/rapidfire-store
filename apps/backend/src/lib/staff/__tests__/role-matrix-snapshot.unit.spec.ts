import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { OLD_ACTORS, decideKey, requestKeys } from "./role-matrix"

// The allow/deny matrix of every role that existed before the agent roles (and of unassigned, legacy and unknown
// accounts) across every discovered admin route and every policy row. New roles and new permissions must be additive:
// this file fails if any of these answers changes. Regenerate ONLY on purpose with ROLE_MATRIX_WRITE=1.
const FIXTURE = join(__dirname, "fixtures", "old-role-matrix.json")

if (process.env.ROLE_MATRIX_WRITE === "1" && !existsSync(FIXTURE)) {
  it("writes the snapshot", () => {
    const matrix: Record<string, string> = {}
    for (const key of requestKeys()) matrix[key] = OLD_ACTORS.map((a) => (decideKey(a, key) ? "1" : "0")).join("")
    mkdirSync(dirname(FIXTURE), { recursive: true })
    const lines = Object.entries(matrix).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`)
    writeFileSync(FIXTURE, `{"actors": ${JSON.stringify(OLD_ACTORS.map((a) => a.name))}, "matrix": {\n${lines.join(",\n")}\n}}\n`)
  })
} else {
  describe("existing roles keep exactly the access they had", () => {
    const snapshot = JSON.parse(readFileSync(FIXTURE, "utf8")) as { actors: string[]; matrix: Record<string, string> }

    // Restock stock/history reads now use inventory permissions and the gate redacts costs.
    // Preserve the immutable pre-agent fixture for every other recorded request.
    const mergedBaseline = {
      ...snapshot.matrix,
      // Order-status audit: exact address-free order delivery read follows existing customer/order read access.
      "GET /admin/deliveries/orders/x_000000000000 {}": "1111101110",
      "GET /admin/inventory-ops/restock {}": "1111101110",
      "GET /admin/inventory-ops/restock/stock.csv {}": "1111101110",
      "GET /admin/inventory-ops/restock/x_000000000000 {}": "1111101110",
      // Owner decision 2026-12-04 (staff self-read): every signed-in role, including an unknown role key and the
      // integration key, reads its own /admin/users/me and /admin/staff/me (actors: owner manager fulfilment support
      // accountant integration unassigned_ro unassigned_full legacy unknown).
      "GET /admin/users/me {}": "1111111111",
      "HEAD /admin/users/me {}": "1111101111",
      "GET /admin/staff/me {}": "1111111111",
      // Owner decision 2026-12-04 (managers create staff): staff.invite opens the Staff page and the role route for
      // managers; the role they may give is decided inside the role transaction (roleChangeRefusal).
      "GET /admin/staff/roles {}": "1100000110",
      "HEAD /admin/staff/roles {}": "1100000110",
      "POST /admin/staff/roles/x_000000000000 {}": "1100000110",
      // Owner question 75 (2026-12-05): every signed-in role reads the store record (like /admin/users/me, an unknown
      // role key included); the integration key keeps its exact contract. Deeper paths keep admin.read.
      "GET /admin/stores {}": "1111101111",
      "HEAD /admin/stores {}": "1111101111",
      "GET /admin/stores/x_000000000000 {}": "1111101111",
      "GET /admin/stores/zz {}": "1111101111",
      "HEAD /admin/stores/zz {}": "1111101111",
      // Audit of 2026-12-27 (M3): a stock location holds the links that checkout needs, so changing one is a store setting.
      "DELETE /admin/stock-locations {}": "1000000110",
      "DELETE /admin/stock-locations/x_000000000000 {}": "1000000110",
      "DELETE /admin/stock-locations/zz {}": "1000000110",
      "DELETE /admin/stock-locations/zz/yy {}": "1000000110",
      "PATCH /admin/stock-locations {}": "1000000110",
      "PATCH /admin/stock-locations/zz {}": "1000000110",
      "PATCH /admin/stock-locations/zz/yy {}": "1000000110",
      "POST /admin/stock-locations {}": "1000000110",
      "POST /admin/stock-locations/x_000000000000 {}": "1000000110",
      "POST /admin/stock-locations/x_000000000000/fulfillment-providers {}": "1000000110",
      "POST /admin/stock-locations/x_000000000000/fulfillment-sets {}": "1000000110",
      "POST /admin/stock-locations/x_000000000000/sales-channels {}": "1000000110",
      "POST /admin/stock-locations/zz {}": "1000000110",
      "POST /admin/stock-locations/zz/yy {}": "1000000110",
      "PUT /admin/stock-locations {}": "1000000110",
      "PUT /admin/stock-locations/zz {}": "1000000110",
      "PUT /admin/stock-locations/zz/yy {}": "1000000110",
    }

    it("covers the whole route surface", () => {
      expect(snapshot.actors).toEqual(OLD_ACTORS.map((a) => a.name))
      expect(Object.keys(snapshot.matrix).length).toBeGreaterThan(1000)
    })

    it("answers every recorded request the same for owner, manager, fulfilment, support, accountant, integration, unassigned, legacy and unknown", () => {
      const changed: string[] = []
      for (const [key, expected] of Object.entries(mergedBaseline)) {
        // Round 4b: unassigned accounts lost the personal and payment read keys on purpose (UNASSIGNED_READS), so
        // that one column may only NARROW (1 to 0); every other actor, and any widening, must still match.
        const unassigned = OLD_ACTORS.findIndex((a) => a.name === "unassigned_read_only")
        const actual = OLD_ACTORS.map((a, i) => {
          const now = decideKey(a, key)
          return i === unassigned && !now && expected[i] === "1" ? "1" : now ? "1" : "0"
        }).join("")
        if (actual !== expected) changed.push(`${key}  was ${expected} now ${actual}`)
      }
      expect(changed).toEqual([])
    })
  })
}
