import {
  ImportCustomerRow,
  chooseOrderCustomer,
  isImportCreatedAccount,
  isImportCreatedGuest,
  resolveImportedCustomer,
} from "../convex-export"

const row = (
  id: string,
  email: string,
  metadata: Record<string, unknown> | null = null,
  has_account = true
): ImportCustomerRow => ({ id, email, has_account, metadata })

describe("resolveImportedCustomer (email adoption refused)", () => {
  const imported = row("cus_imported", "a@example.com", { legacy_user_id: "u1" })
  const verified = new Map([["u1", "cus_imported"]])

  it("creates a customer when nothing in Medusa uses the email", () => {
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: undefined,
        accountByEmail: undefined,
        accountIdByLegacyUser: new Map(),
        emailHasAuthIdentity: false,
      })
    ).toEqual({ action: "create" })
  })

  it("never adopts a native account with the same email", () => {
    const native = row("cus_native", "a@example.com")
    const result = resolveImportedCustomer({
      legacyUserId: "u1",
      customerByLegacyUser: undefined,
      accountByEmail: native,
      accountIdByLegacyUser: new Map(),
      emailHasAuthIdentity: true,
    })
    expect(result).toEqual({
      action: "skip",
      reason: "native_account_with_email",
      existing_customer_id: "cus_native",
    })
  })

  it("never links a pre-existing auth identity when no customer exists", () => {
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: undefined,
        accountByEmail: undefined,
        accountIdByLegacyUser: new Map(),
        emailHasAuthIdentity: true,
      })
    ).toEqual({ action: "skip", reason: "auth_identity_with_email" })
  })

  it("recognises a customer the import created (idempotent re-run)", () => {
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: imported,
        accountByEmail: imported,
        accountIdByLegacyUser: verified,
        emailHasAuthIdentity: true,
      })
    ).toEqual({ action: "reuse", customer: imported })
  })

  it("does not trust a legacy_user_id written into a native customer's own metadata", () => {
    const forged = row("cus_forged", "attacker@example.com", { legacy_user_id: "u1" })
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: forged,
        accountByEmail: undefined,
        accountIdByLegacyUser: new Map(), // no loyalty account carries u1
        emailHasAuthIdentity: false,
      })
    ).toEqual({
      action: "skip",
      reason: "legacy_marker_unverified",
      existing_customer_id: "cus_forged",
    })
    // The loyalty account says u1 belongs to a different customer.
    expect(
      resolveImportedCustomer({
        legacyUserId: "u1",
        customerByLegacyUser: forged,
        accountByEmail: undefined,
        accountIdByLegacyUser: verified,
        emailHasAuthIdentity: false,
      }).action
    ).toBe("skip")
  })
})

describe("import-created checks", () => {
  it("requires both the metadata marker and a matching loyalty account", () => {
    const c = row("cus_1", "a@example.com", { legacy_user_id: "u1" })
    expect(isImportCreatedAccount(c, new Map([["u1", "cus_1"]]))).toBe(true)
    expect(isImportCreatedAccount(c, new Map())).toBe(false)
    expect(isImportCreatedAccount(row("cus_2", "b@example.com"), new Map())).toBe(false)
    expect(
      isImportCreatedAccount(row("cus_3", "c@example.com", { legacy_user_id: "u1" }, false), new Map([["u1", "cus_3"]]))
    ).toBe(false)
  })

  it("recognises import-created guests only", () => {
    expect(
      isImportCreatedGuest(row("g1", "g@example.com", { legacy_source: "convex", legacy_guest: true }, false))
    ).toBe(true)
    expect(isImportCreatedGuest(row("g2", "g@example.com", null, false))).toBe(false)
    expect(isImportCreatedGuest(row("g3", "g@example.com", { legacy_source: "convex", legacy_guest: true }, true))).toBe(false)
  })
})

describe("chooseOrderCustomer", () => {
  const importedAccount = row("cus_imported", "a@example.com", { legacy_user_id: "u1" })
  const maps = {
    accountByLegacyUser: new Map([["u1", importedAccount]]),
    accountByEmail: new Map([["a@example.com", importedAccount]]),
    guestByEmail: new Map<string, ImportCustomerRow>(),
    foreignAccountEmails: new Set<string>(),
    foreignGuestEmails: new Set<string>(),
  }

  it("attaches to the account the import created for the order's user", () => {
    expect(
      chooseOrderCustomer({ ...maps, isStaffUser: false, userId: "u1", email: "other@example.com" })
    ).toEqual({ kind: "account", customer: importedAccount })
  })

  it("attaches a guest order to an import-created account with the same email", () => {
    expect(
      chooseOrderCustomer({ ...maps, isStaffUser: false, userId: null, email: "a@example.com" })
    ).toEqual({ kind: "account", customer: importedAccount })
  })

  it("sends a guest order whose email matches a native account to a new guest customer", () => {
    expect(
      chooseOrderCustomer({
        ...maps,
        foreignAccountEmails: new Set(["victim@example.com"]),
        isStaffUser: false,
        userId: null,
        email: "victim@example.com",
      })
    ).toEqual({ kind: "new_guest", foreignAccountEmail: true })
  })

  it("does not attach a staff user's order by user id", () => {
    expect(
      chooseOrderCustomer({ ...maps, isStaffUser: true, userId: "u1", email: "staff@example.com" }).kind
    ).toBe("new_guest")
  })

  it("reuses an import-created guest and never a native guest", () => {
    const guest = row("g1", "g@example.com", { legacy_source: "convex", legacy_guest: true }, false)
    expect(
      chooseOrderCustomer({
        ...maps,
        guestByEmail: new Map([["g@example.com", guest]]),
        isStaffUser: false,
        userId: null,
        email: "g@example.com",
      })
    ).toEqual({ kind: "guest", customer: guest })
    expect(
      chooseOrderCustomer({
        ...maps,
        foreignGuestEmails: new Set(["n@example.com"]),
        isStaffUser: false,
        userId: null,
        email: "n@example.com",
      })
    ).toEqual({ kind: "unattached" })
  })
})
