import { anonymisedReference, bundleCsv, exportBundle, previewDigest, signPreview, verifyPreview } from "../privacy"
import { suppressionHash } from "../../email/suppression-hash"
import { recordKey } from "../erasure-state"

describe("data request privacy boundaries", () => {
  const snapshot = {
    customer: [{ id: "cus_example", email: "requester@example.com", metadata: { favourite: "flower", access_token: "secret", password_hash: "secret" } }],
    auth_identities: [{ id: "auth_example", app_metadata: { customer_id: "cus_example" }, provider_identities: [
      { id: "prov_example", provider: "emailpass", entity_id: "requester@example.com", provider_metadata: { password: "secret" }, user_metadata: { email: "requester@example.com", access_token: "secret" } },
    ], verifications: [{ id: "authver_example", entity_id: "verified@example.com", entity_type: "email", requested_at: "2026-01-01", provider_metadata: { code: "secret" } }] }],
    payments: [{ id: "pay_example", amount: 42, data: { reference: "RF-TEST", access_token: "secret", card_number: "secret" }, refunds: [{ id: "refund_example", amount: 5, note: "Internal discussion", metadata: { internal_note: "Internal discussion" } }] }],
    staff_notes: [{ id: "note_example", body: "Internal discussion" }],
    staff_audit: [{ id: "audit_example", action: "data_request.preview", actor_id: "usr_example", summary: "Internal discussion", changes: { internal_note: "Internal discussion" } }],
    loyalty_accounts: [{ id: "loy_example", store_credit_cents: 100, metadata: { legacy_internal: "Internal discussion" } }],
  }

  it("exports customer data but excludes credentials, provider secrets and staff notes", () => {
    const bundle = exportBundle(snapshot)
    const encoded = JSON.stringify(bundle)
    expect(encoded).toContain("requester@example.com")
    expect(encoded).not.toContain("favourite")
    expect(bundle.exclusions).toContain("Unreviewed metadata and staff-authored free text pending an approved disclosure policy")
    expect(encoded).toContain("RF-TEST")
    expect(encoded).toContain("verified@example.com")
    expect(bundle.data.staff_audit[0]).toEqual({ id: "audit_example", action: "data_request.preview" })
    expect(encoded).not.toContain("secret")
    expect(encoded).not.toContain("Internal discussion")
    expect(bundle.exclusions).toContain("Staff notes and internal moderation notes pending counsel approval")
  })

  it("hashes only trimmed case-folded addresses and uses a distinct namespace", () => {
    expect(suppressionHash(" REQUESTER@EXAMPLE.COM ")).toBe(suppressionHash("requester@example.com"))
    expect(suppressionHash("requester+tag@example.com")).not.toBe(suppressionHash("requester@example.com"))
    expect(suppressionHash("requester@example.com")).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(suppressionHash("requester@example.com")).not.toContain("requester")
  })

  it.each(["JSON", "CSV"])("CCPA10: %s discloses raw unsubscribe records without internal suppression membership", (format) => {
    const raw = { id: "supp_raw", email: " REQUESTER@EXAMPLE.COM ", reason: "unsubscribed", created_at: "2026-01-01T00:00:00Z", source: "private-raw-source", future_private_column: "private-raw-column" }
    const hidden = [
      suppressionHash("requester@example.com"),
      ...["record", "legacy-user", "legacy-order", "auth-provider", "recovery"].map((kind) => recordKey("subject_example", kind)),
      "future-marker:opaque-digest",
      "alias@example.com",
      "other@example.com",
      null,
      "",
    ].map((email, index) => ({ id: `supp_internal_${index}`, email, reason: "manual", created_at: `internal-created-${index}`, updated_at: `internal-updated-${index}`, deleted_at: `internal-deleted-${index}`, source: `private-manifest-${index}` }))
    const input = { customer: [{ id: "cus_example", email: "requester@example.com" }], email_suppressions: [raw, ...hidden] }
    const before = JSON.stringify(input)
    const bundle = exportBundle(input)
    const encoded = format === "JSON" ? JSON.stringify(bundle) : bundleCsv(bundle)
    for (const row of hidden) {
      for (const field of ["id", "email", "created_at", "updated_at", "deleted_at", "source"] as const) {
        if (row[field]) expect(encoded).not.toContain(row[field])
      }
    }
    expect(bundle.data.email_suppressions).toEqual([{ id: "supp_raw", email: " REQUESTER@EXAMPLE.COM ", reason: "unsubscribed", created_at: "2026-01-01T00:00:00Z" }])
    expect(encoded).toContain("supp_raw")
    expect(encoded).toContain("unsubscribed")
    expect(encoded).not.toContain("private-raw-source")
    expect(encoded).not.toContain("private-raw-column")
    expect(JSON.stringify(input)).toBe(before)
    expect(previewDigest(input)).not.toBe(previewDigest({ ...input, email_suppressions: [raw] }))
  })

  it.each([undefined, null, "", suppressionHash("requester@example.com"), "future-marker:opaque-digest"])("CCPA10: no suppression is disclosed without a raw primary address (%s)", (email) => {
    const bundle = exportBundle({ customer: [{ id: "cus_example", email }], email_suppressions: [{ id: "supp_hidden", email: email ?? "requester@example.com", reason: "manual", created_at: "hidden-created" }] })
    expect(bundle.data.email_suppressions).toEqual([])
    for (const encoded of [JSON.stringify(bundle), bundleCsv(bundle)]) {
      expect(encoded).not.toContain("supp_hidden")
      expect(encoded).not.toContain("hidden-created")
    }
  })

  it("binds a short-lived dry run to the actor, customer, action and complete data snapshot", () => {
    const digest = previewDigest(snapshot)
    const token = signPreview({ actor: "usr_example", customer: "cus_example", digest, expires: 2000 }, "test-secret")
    expect(verifyPreview(token, { actor: "usr_example", customer: "cus_example", digest }, "test-secret", 1000)).toBe(true)
    expect(verifyPreview(token, { actor: "usr_other", customer: "cus_example", digest }, "test-secret", 1000)).toBe(false)
    expect(verifyPreview(token, { actor: "usr_example", customer: "cus_other", digest }, "test-secret", 1000)).toBe(false)
    expect(verifyPreview(token, { actor: "usr_example", customer: "cus_example", digest: previewDigest({ ...snapshot, customer: [] }) }, "test-secret", 1000)).toBe(false)
    expect(verifyPreview(token, { actor: "usr_example", customer: "cus_example", digest }, "test-secret", 2000)).toBe(false)
    expect(verifyPreview(token + "tampered", { actor: "usr_example", customer: "cus_example", digest }, "test-secret", 1000)).toBe(false)
    expect(token).not.toContain("requester")
  })

  it("uses stable anonymised references without a reversible email or customer id", () => {
    expect(anonymisedReference("cus_example", "test-secret")).toMatch(/^anon_[a-f0-9]{32}$/)
    expect(anonymisedReference("cus_example", "test-secret")).toBe(anonymisedReference("cus_example", "test-secret"))
  })

  it("produces a complete sectioned CSV and guards formula cells", () => {
    const csv = bundleCsv(exportBundle({ customer: [{ id: "cus_example", first_name: "=1+1", email: "requester@example.com" }] }))
    expect(csv.split("\r\n")[0]).toBe('"section","row_id","field","value"')
    expect(csv).toContain("'=1+1")
    expect(csv).toContain("requester@example.com")
    expect(csv).toContain("exclusions")
  })
})
