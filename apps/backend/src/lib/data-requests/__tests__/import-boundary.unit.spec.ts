jest.mock("../../convex-export", () => ({
  ...jest.requireActual("../../convex-export"),
  openConvexExport: jest.fn(),
  writeImportReport: jest.fn(() => "synthetic-report"),
}))
import { openConvexExport, writeImportReport } from "../../convex-export"
import importCustomers from "../../../scripts/import-convex-customers"
import importOrders from "../../../scripts/import-convex-orders"
import { importRowIsErased, recordKey } from "../erasure-state"
import { suppressionHash } from "../../email/suppression-hash"

// Import entry points run against memory doubles only. No export, database, report file or provider is used.
function fixture(erased: boolean, byEmail: boolean) {
  const row = { _id: "legacy_order", userId: "legacy_one", email: "requester@example.com", contactEmail: "requester@example.com", shippingAddress: { firstName: "Sample", lastName: "Customer" }, payment: {}, items: [] }
  jest.mocked(openConvexExport).mockResolvedValue({
    source: "synthetic",
    readAll: async () => [],
    has: () => false,
    stream: async function* (table: string) { yield table === "users" ? { _id: "legacy_one", email: row.email, name: "Sample" } : row },
  } as never)
  const write = jest.fn(async () => { throw new Error("Synthetic write reached") })
  const info = jest.fn()
  const lock = { execute: jest.fn(async (_key: string, job: () => Promise<any>) => job()) }
  const services: Record<string, any> = {
    locking: lock,
    logger: { info, warn: jest.fn(), error: jest.fn() },
    query: { graph: async ({ entity }: any) => ({ data: entity === "region" ? [{ id: "reg_example" }] : entity === "store" ? [{ id: "store_example", default_sales_channel_id: "sc_example" }] : [] }) },
    link: { create: write },
    customer: { listCustomers: async () => [], createCustomers: write },
    auth: { listProviderIdentities: async () => [], createAuthIdentities: write },
    loyalty: { listLoyaltyAccounts: async () => [] },
    order: { listOrders: async () => [], createOrders: write },
    payment: {},
    emailLifecycle: { listEmailSuppressions: async ({ email }: any) => erased && email.includes(byEmail ? suppressionHash(row.email) : recordKey(row.userId, "legacy-user")) ? [{ id: "supp_one" }] : [] },
  }
  return { container: { resolve: (key: string) => services[key] }, write, info, lock }
}

describe("import erasure boundary", () => {
  it.each([false, true])("F7: a suppressed customer import makes no profile, address or identity (email marker %s)", async (byEmail) => {
    const db = fixture(true, byEmail)
    await importCustomers({ container: db.container } as never)
    expect(db.write).not.toHaveBeenCalled()
    expect(db.lock.execute).toHaveBeenCalledWith("data-requests", expect.any(Function), { timeout: 10, expire: 900 })
  })

  it.each([false, true])("F7: a suppressed order import makes no order or guest profile (email marker %s)", async (byEmail) => {
    const db = fixture(true, byEmail)
    await importOrders({ container: db.container } as never)
    expect(db.write).not.toHaveBeenCalled()
    expect(db.lock.execute).toHaveBeenCalledWith("data-requests", expect.any(Function), { timeout: 10, expire: 900 })
  })

  it("the unsuppressed control reaches the customer writer", async () => {
    const db = fixture(false, false)
    await expect(importCustomers({ container: db.container } as never)).rejects.toThrow("Synthetic write reached")
    expect(db.write).toHaveBeenCalledTimes(1)
  })
})


describe("durable guest-order import boundary", () => {
  it("R5: a corrected guest contact cannot reach ingestion or optional internal-report collection", async () => {
    const db = fixture(false, false)
    const guest = { _id: "legacy_guest", userId: null, contactEmail: "corrected@example.com", orderNumber: 42, shippingAddress: {}, payment: {}, items: [] }
    jest.mocked(openConvexExport).mockResolvedValue({ source: "synthetic", readAll: async () => [], has: () => false, stream: async function* () { yield guest } } as never)
    const original = db.container.resolve
    db.container.resolve = (key: string) => key === "emailLifecycle" ? { listEmailSuppressions: async ({ email }: any) => email.includes(recordKey("legacy_guest", "legacy-order")) ? [{ id: "supp_guest" }] : [] } : original(key)
    process.env.CONVEX_IMPORT_INTERNAL_NOTES = "true"
    jest.mocked(writeImportReport).mockClear()
    try {
      await importOrders({ container: db.container } as never)
      expect(db.write).not.toHaveBeenCalled()
      const internal = jest.mocked(writeImportReport).mock.calls.find((args) => args[0] === "import-convex-orders.internal.jsonl")
      expect(internal).toBeDefined()
      expect(internal?.[1]).toBe("")
    } finally { delete process.env.CONVEX_IMPORT_INTERNAL_NOTES }
  })
})


it("R5: every supplied contact and legacy identifier is checked, not just the first alias", async () => {
  const scope = { resolve: () => ({ listEmailSuppressions: async ({ email }: any) => email.includes(suppressionHash("removed@example.com")) || email.includes(recordKey("legacy_removed", "legacy-user")) ? [{ id: "supp_one" }] : [] }) }
  expect(await importRowIsErased(scope, { _id: "new_guest", email: "corrected@example.com", contactEmail: " REMOVED@EXAMPLE.COM " }, "order")).toBe(true)
  expect(await importRowIsErased(scope, { legacy_user_id: "new_user", userId: "legacy_removed", contactEmail: "corrected@example.com" }, "order")).toBe(true)
})

it("R5: an erasure after collection suppresses the optional report before file emission", async () => {
  const db = fixture(false, false)
  const guest = { _id: "legacy_guest", userId: null, contactEmail: "requester@example.com", orderNumber: 42, shippingAddress: {}, payment: {}, items: [] }
  jest.mocked(openConvexExport).mockResolvedValue({ source: "synthetic", readAll: async () => [], has: () => false, stream: async function* () { yield guest } } as never)
  let erased = false
  db.write.mockImplementation(async () => { erased = true; throw new Error("Synthetic write reached") })
  const original = db.container.resolve
  db.container.resolve = (key: string) => key === "emailLifecycle" ? { listEmailSuppressions: async ({ email }: any) => erased && email.includes(recordKey("legacy_guest", "legacy-order")) ? [{ id: "supp_guest" }] : [] } : original(key)
  process.env.CONVEX_IMPORT_INTERNAL_NOTES = "true"
  jest.mocked(writeImportReport).mockClear()
  try {
    await importOrders({ container: db.container } as never)
    expect(db.write).toHaveBeenCalled()
    const internal = jest.mocked(writeImportReport).mock.calls.find((args) => args[0] === "import-convex-orders.internal.jsonl")
    expect(internal).toBeDefined()
    expect(internal?.[1]).toBe("")
  } finally { delete process.env.CONVEX_IMPORT_INTERNAL_NOTES }
})
