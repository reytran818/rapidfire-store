import { mergeMetadata } from "@medusajs/framework/utils"
import {
  scrubCustomerMetadata,
  scrubOrderMetadata,
} from "../../lib/convex-export"
import { buildMetadataPatch } from "../scrub-legacy-metadata"

describe("buildMetadataPatch (single atomic write)", () => {
  it("never nulls the record: keeps the legacy marker and deletes removed keys via ''", () => {
    const original = {
      legacy_user_id: "u1",
      legacy_fid: "firebase-id",
      membership: { tier: "gold", contact: { phone: "x" } },
      keep: "yes",
    }
    const scrubbed = scrubCustomerMetadata(original)
    expect(scrubbed.changed).toBe(true)
    const patch = buildMetadataPatch(original, scrubbed.metadata)

    expect(patch).not.toBeNull()
    expect(patch.legacy_fid).toBe("")
    expect(patch).not.toHaveProperty("legacy_user_id")
    expect(patch).not.toHaveProperty("keep")

    // Applying the patch with Medusa's own merge yields exactly the scrubbed object.
    expect(mergeMetadata(original, patch)).toEqual(scrubbed.metadata)
    expect(mergeMetadata(original, patch).legacy_user_id).toBe("u1")
  })

  it("works for orders and leaves legacy_order_id alone", () => {
    const original = {
      legacy_order_id: "o1",
      legacy_courier: { name: "x" },
      legacy_internal: "secret",
      legacy_payment: { status: "paid", staff_email: "s@example.com" },
    }
    const scrubbed = scrubOrderMetadata(original)
    const patch = buildMetadataPatch(original, scrubbed.metadata)
    expect(patch.legacy_courier).toBe("")
    expect(patch.legacy_internal).toBe("")
    expect(patch).not.toHaveProperty("legacy_order_id")
    expect(mergeMetadata(original, patch)).toEqual(scrubbed.metadata)
  })

  it("is idempotent: a scrubbed record produces an empty patch", () => {
    const original = { legacy_user_id: "u1", legacy_fid: "f", membership: { contact: { a: 1 } } }
    const once = scrubCustomerMetadata(original).metadata
    const again = scrubCustomerMetadata(once)
    expect(again.changed).toBe(false)
    expect(buildMetadataPatch(once, again.metadata)).toEqual({})
  })
})
