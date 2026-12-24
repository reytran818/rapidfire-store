import { ImportCustomerRow, resolveImportedCustomer } from "../../lib/convex-export"
import { indexImportedCustomers } from "../import-convex-customers"

const row = (
  id: string,
  email: string,
  metadata: Record<string, unknown> | null = null
): ImportCustomerRow => ({ id, email, has_account: true, metadata })

describe("indexImportedCustomers", () => {
  const genuine = row("cus_genuine", "a@example.com", { legacy_user_id: "u1" })
  // A native customer who wrote a real Convex id into their own metadata.
  const forged = row("cus_forged", "native@example.com", { legacy_user_id: "u1" })

  it("prefers the customer the loyalty account points to over a metadata match", () => {
    const index = indexImportedCustomers(
      [forged, genuine],
      new Map([["u1", "cus_genuine"]])
    )
    expect(index.get("u1")).toBe(genuine)
  })

  it("ignores metadata-only matches entirely", () => {
    const index = indexImportedCustomers([forged], new Map())
    expect(index.size).toBe(0)
  })

  it("does not let a forged marker make the Convex user be skipped", () => {
    const accountIdByLegacyUser = new Map<string, string>()
    const index = indexImportedCustomers([forged], accountIdByLegacyUser)
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: index.get("u1"),
        accountByEmail: undefined,
        accountIdByLegacyUser,
        emailHasAuthIdentity: false,
      })
    ).toEqual({ action: "create" })
  })

  it("still reuses the genuine imported customer when a forger also holds the marker", () => {
    const accountIdByLegacyUser = new Map([["u1", "cus_genuine"]])
    const index = indexImportedCustomers([forged, genuine], accountIdByLegacyUser)
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: index.get("u1"),
        accountByEmail: genuine,
        accountIdByLegacyUser,
        emailHasAuthIdentity: true,
      })
    ).toEqual({ action: "reuse", customer: genuine })
  })

  it("skips a loyalty pointer whose customer no longer exists", () => {
    expect(
      indexImportedCustomers([], new Map([["u1", "cus_gone"]])).size
    ).toBe(0)
  })
})
