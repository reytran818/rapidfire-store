import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { EventEmitter } from "node:events"
import { AGENT_ROLES } from "../roles"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { decide, requestKeys, type Actor } from "./role-matrix"

// The pure `decide` mirror in role-matrix.ts must agree with the REAL staffGate (policy lookup, live role read,
// integration path, self-edit exemption, requirements raised by the body). If gate.ts changes behaviour, this fails.
jest.setTimeout(120_000)

// These suites check role and permission admission only. Collection Mark as paid with no provider_id is also refused
// on content unless the local test provider is allowed (gate.unit.spec.ts covers that rule), so allow it here.
const savedTestProvider = process.env.ALLOW_TEST_PAYMENT_PROVIDER
beforeAll(() => { process.env.ALLOW_TEST_PAYMENT_PROVIDER = "true" })
afterAll(() => {
  if (savedTestProvider === undefined) delete process.env.ALLOW_TEST_PAYMENT_PROVIDER
  else process.env.ALLOW_TEST_PAYMENT_PROVIDER = savedTestProvider
})

function scopeFor(role: string | null) {
  const service = {
    listStaffApiKeyRoles: async () => (role ? [{ role }] : []),
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => (role ? [{ user_id: "user_1", role }] : []),
    createStaffAuditEntries: async () => ({ id: "stfaud_1" }),
  }
  const scope = { resolve: (key: string) => (key === "staff" ? service : key === "user" ? { listUsers: async () => [{ id: "user_1" }] } : key === "payment" ? { retrievePayment: async () => ({ amount: 1 }) } : { error: () => undefined, warn: () => undefined, info: () => undefined }) }
  return scope
}

async function gateAllows(role: string | null, method: string, path: string, body: unknown, actorType: "user" | "api-key"): Promise<boolean> {
  forgetRole()
  const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true, locals: {}, end: () => undefined, json: (b: unknown) => b })
  const req = { method, originalUrl: path, url: path, body, scope: scopeFor(role), headers: {}, socket: { remoteAddress: "127.0.0.1" }, auth_context: { actor_id: actorType === "user" ? "user_1" : "apk_1", actor_type: actorType } }
  let passed = false
  await staffGate(req as never, res as never, ((err?: unknown) => { if (!err) passed = true }) as never)
  return passed
}

const split = (key: string) => {
  const [method, path, ...rest] = key.split(" ")
  return { method, path, body: JSON.parse(rest.join(" ")) as unknown }
}

const ACTORS: Array<Actor & { type: "user" | "api-key" }> = [
  ...["owner", "manager", "fulfilment", "support", "accountant", "integration", "desk", "catalog", "marketing", "growth", "legacy_full", "superuser"].map((r) => ({ name: r, role: r, unassigned: "read_only" as const, type: "user" as const })),
  { name: "unassigned", role: null, unassigned: "read_only", type: "user" },
  ...[...AGENT_ROLES, "growth"].map((role) => ({ name: `key_${role}`, role, unassigned: "read_only" as const, type: "api-key" as const })),
]

describe("the real staffGate agrees with the matrix mirror", () => {
  const keys = requestKeys().map(split)
  const sample = keys

  it("covers the whole of the route surface", () => {
    expect(sample.length).toBeGreaterThan(1000)
  })

  for (const actor of ACTORS) {
    it(`${actor.name}`, async () => {
      const wrong: string[] = []
      for (const k of sample) {
        const expected = decide(actor, k.method, k.path, k.body)
        const actual = await gateAllows(actor.role, k.method, k.path, k.body, actor.type)
        if (expected !== actual) wrong.push(`${k.method} ${k.path} ${JSON.stringify(k.body)} mirror=${expected} gate=${actual}`)
      }
      expect(wrong).toEqual([])
    })
  }
})
