// Review events-pipeline-3, finding 1: a database error message can carry the query's bindings (Knex interpolates
// them into the message), so every visitor-tracking route and job that binds a raw IP address or coordinates must
// log (and answer) a fixed category and an allow-listed code only, never the error message.

jest.mock("../../data-requests/erasure-state", () => ({ assertIngestionAllowed: async () => undefined }))
jest.mock("../../data-requests/writer-guard", () => ({ withDataWriteLock: async (_scope: unknown, job: () => Promise<unknown>) => job() }))

import { POST as ingestPost } from "../../../api/store/visitor-events/route"
import { POST as locationPost } from "../../../api/store/visitor-events/location/route"
import { GET as healthGet } from "../../../api/admin/visitors/stats/ipinfo/route"
import ipinfoEnrichment from "../../../jobs/ipinfo-enrichment"
import visitorRetention from "../../../jobs/visitor-retention"
import { failureCode, trackingFailureLine } from "../safe-log"

// Synthetic sensitive values: a documentation-range address would be skipped by the lookup, so a public example
// address and a precise point are used. They must never appear in a log line or an answer.
const SECRET_IP = "8.8.4.4"
const SECRET_V6 = "2606:4700:4700::1111"
const LAT = "37.774929"
const LON = "-122.419416"
const SENSITIVE = [SECRET_IP, SECRET_V6, LAT, LON, "tok_SECRET_1234567890"]

/** A Knex-shaped query error: the message repeats the SQL with its bindings interpolated. */
function knexError(code = "42501") {
  const error = new Error(
    `insert into "visitor_event" ("ip", "latitude", "longitude") values ('${SECRET_IP}', ${LAT}, ${LON}) - permission denied for table visitor_event (${SECRET_V6})`
  ) as Error & { code: string }
  error.code = code
  return error
}

const failingDb = () => ({
  raw: async () => {
    throw knexError()
  },
  transaction: async () => {
    throw knexError()
  },
})

function scopeWith(db: unknown, logger?: unknown) {
  return {
    resolve: (key: string) => {
      if (key === "__pg_connection__") return db
      if (key === "logger") return logger
      if (key === "query") return { graph: async () => ({ data: [] }) }
      throw new Error(`unexpected resolve ${key}`)
    },
  }
}

function res() {
  const out: { status?: number; body?: unknown; ended?: boolean } = {}
  const r = {
    setHeader: () => r,
    status: (s: number) => {
      out.status = s
      return r
    },
    json: (b: unknown) => {
      out.body = b
      return r
    },
    end: () => {
      out.ended = true
      return r
    },
  }
  return { r, out }
}

const req = (body: unknown, scope: unknown) =>
  ({
    body,
    scope,
    headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "x-real-ip": SECRET_IP },
    socket: { remoteAddress: "127.0.0.1" },
  }) as never

const env = { ...process.env }
let errors: jest.SpyInstance
beforeEach(() => {
  process.env.TRACKING_ENABLED = "true"
  process.env.VISITOR_HASH_SECRET = "s".repeat(32)
  process.env.IPINFO_TOKEN = "tok_SECRET_1234567890"
  errors = jest.spyOn(console, "error").mockImplementation(() => undefined)
})
afterEach(() => {
  process.env = { ...env }
  errors.mockRestore()
})

const logged = () => errors.mock.calls.map((c) => c.map(String).join(" ")).join("\n")
const expectClean = (text: string) => {
  for (const value of SENSITIVE) expect(text).not.toContain(value)
}

describe("finding 1: no database message reaches a log line or an answer", () => {
  it("the shared line keeps only a fixed category and an allow-listed code", () => {
    expect(trackingFailureLine("location", knexError())).toBe("[visitor-tracking] location failed (code 42501)")
    expect(failureCode(Object.assign(new Error("x"), { code: "ECONNRESET" }))).toBe("ECONNRESET")
    // A code that is not on the allow-list (anything could be put there) is never repeated.
    expect(failureCode(Object.assign(new Error("x"), { code: SECRET_IP }))).toBe("unknown")
    expect(failureCode(Object.assign(new Error("x"), { code: `${LAT},${LON}` }))).toBe("unknown")
    expect(failureCode("plain text")).toBe("unknown")
    expectClean(trackingFailureLine("ingest", knexError()))
  })

  it("POST /store/visitor-events/location logs no address or coordinates when the insert fails", async () => {
    const { r, out } = res()
    await locationPost(req({ vid: "a".repeat(32), lat: Number(LAT), lon: Number(LON), accuracy: 12 }, scopeWith(failingDb())), r as never)
    expect(out.status).toBe(202)
    expect(errors).toHaveBeenCalled()
    expect(logged()).toContain("[visitor-tracking] location failed (code 42501)")
    expectClean(logged())
    expectClean(JSON.stringify(out.body))
  })

  it("POST /store/visitor-events logs no address when the event upsert fails", async () => {
    const { r, out } = res()
    await ingestPost(req({ v: 1, vid: "a".repeat(32), events: [{ type: "page_view", path: "/us/store" }] }, scopeWith(failingDb())), r as never)
    expect(out.status).toBe(202)
    expect(errors).toHaveBeenCalled()
    expect(logged()).toContain("[visitor-tracking] ingest failed (code 42501)")
    expectClean(logged())
    expectClean(JSON.stringify(out.body))
  })

  it("the ipinfo enrichment and retention jobs log no address when the database fails", async () => {
    const lines: string[] = []
    const logger = { info: (m: string) => lines.push(m), error: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) }
    const throwingContainer = { resolve: (key: string) => (key === "logger" ? logger : (() => { throw knexError() })()) }
    await ipinfoEnrichment(throwingContainer as never)
    await visitorRetention(scopeWith(failingDb(), logger) as never)
    expect(lines.join("\n")).toContain("[visitor-tracking] retention failed (code 42501)")
    expect(lines.join("\n")).toContain("[visitor-tracking] ipinfo enrichment failed (code 42501)")
    expectClean(lines.join("\n"))
  })

  it("GET /admin/visitors/stats/ipinfo answers a fixed message, never the database text", async () => {
    const { r, out } = res()
    await healthGet({ scope: scopeWith(failingDb()) } as never, r as never)
    expect(out.status).toBe(500)
    expectClean(JSON.stringify(out.body))
    expect(JSON.stringify(out.body)).toContain("ipinfo health unavailable (code 42501)")
  })
})

describe("finding 1 as a class: no visitor-tracking route or job reads an error message", () => {
  it("source scan", () => {
    const { readdirSync, readFileSync, statSync } = require("node:fs") as typeof import("node:fs")
    const { join } = require("node:path") as typeof import("node:path")
    const root = join(__dirname, "../../..")
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)
        if (name === "__tests__") return []
        return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : []
      })
    const files = [
      ...walk(join(root, "api/store/visitor-events")),
      ...walk(join(root, "api/admin/visitors")),
      ...walk(join(root, "lib/visitor-tracking")),
      join(root, "jobs/ipinfo-enrichment.ts"),
      join(root, "jobs/visitor-retention.ts"),
    ]
    expect(files.length).toBeGreaterThan(10)
    const offenders = files.filter((file) => /\.message\b/.test(readFileSync(file, "utf8")))
    expect(offenders).toEqual([])
  })
})
