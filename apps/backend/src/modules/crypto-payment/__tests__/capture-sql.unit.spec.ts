import fs from "fs"
import path from "path"
import {
  buildCandidateListQuery,
  CANDIDATE_SELECT,
  listCaptureCandidates,
  LOAD_CANDIDATE_SQL,
  loadCaptureCandidate,
} from "../lib/capture-container"

// The capture queries are raw SQL that no unit test can execute. These tests pin their shape (placeholders match
// bindings, no jsonb `?` operator, columns the mapper reads) and check that check-reports-sql.ts runs them.

const count = (sql: string) => (sql.match(/\?/g) ?? []).length

describe("crypto capture SQL", () => {
  it("has one placeholder per binding for every filter combination", () => {
    for (const orderId of [null, "order_1"]) {
      for (const createdAfter of [null, new Date(0)]) {
        const { sql, bindings } = buildCandidateListQuery({ orderId, createdAfter, limit: 20 })
        expect(count(sql)).toBe(bindings.length)
        expect(bindings[0]).toBe("pp_crypto_default")
        expect(bindings.slice(-2)).toEqual([20, 0])
      }
    }
    expect(count(LOAD_CANDIDATE_SQL)).toBe(1)
  })

  it("selects every column the candidate mapper reads and joins live rows only", () => {
    for (const column of ["p.id", "p.provider_id", "p.captured_at", "p.canceled_at", "p.data", "p.created_at", "order_id", "order_status"]) {
      expect(CANDIDATE_SELECT).toContain(column)
    }
    const { sql } = buildCandidateListQuery({ orderId: null, createdAfter: null, limit: 1 })
    expect(sql).toMatch(/p\.deleted_at is null/)
    expect(sql).toMatch(/o\.deleted_at is null/)
    expect(sql).toMatch(/opc\.deleted_at is null/)
    expect(sql).toMatch(/captured_at is null/)
    expect(sql).not.toMatch(/`/)
  })

  it("runs through the db helpers and maps rows", async () => {
    const calls: Array<{ sql: string; bindings: readonly unknown[] | undefined }> = []
    const db = {
      raw: async (sql: string, bindings?: readonly unknown[]) => {
        calls.push({ sql, bindings })
        return { rows: [{ id: "pay_1", provider_id: "pp_crypto_default", amount: "5", data: {}, order_id: "o1", order_status: "pending" }] }
      },
      transaction: async () => {
        throw new Error("unused")
      },
    }
    const list = await listCaptureCandidates(db as never, { orderId: null, createdAfter: null, limit: 3 })
    expect(list[0]).toMatchObject({ id: "pay_1", order_id: "o1", order_status: "pending" })
    expect((await loadCaptureCandidate(db as never, "pay_1"))?.id).toBe("pay_1")
    expect(calls).toHaveLength(2)
  })

  it("is run against a real database by check-reports-sql.ts", () => {
    const script = fs.readFileSync(path.join(__dirname, "..", "..", "..", "scripts", "check-reports-sql.ts"), "utf8")
    expect(script).toContain("listCaptureCandidates")
    expect(script).toContain("loadCaptureCandidate")
  })

  it("needs the Redis locking module: production refuses to boot without REDIS_URL, which registers it", () => {
    const config = fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "medusa-config.ts"), "utf8")
    expect(config).toContain(`resolve: "./src/modules/ordered-locking"`)
    expect(config).toMatch(/isProduction && !redisUrl[\s\S]{0,200}REDIS_URL is required/)
  })
})
