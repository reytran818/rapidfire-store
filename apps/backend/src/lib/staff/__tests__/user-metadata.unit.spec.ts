// Review staff-access-owner-2: every staff_ key in user metadata is reserved against client writes (merge and full
// replacement), so no client can forge or clear anything that looks like staff state.
import { MedusaError } from "@medusajs/framework/utils"
import { protectReservedMetadata } from "../user-metadata"

const refused = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    return (error as MedusaError).type
  }
  return "allowed"
}

describe("reserved staff_ metadata keys", () => {
  it("refuses setting, forging or clearing any staff_ key, in any case", () => {
    for (const next of [{ staff_invite_pending: null }, { staff_role: "owner" }, { STAFF_x: 1 }, { Staff_y: undefined }]) {
      expect(refused(() => protectReservedMetadata(next, {}))).toBe(MedusaError.Types.FORBIDDEN)
    }
  })

  it("refuses a full replacement that would clear an existing staff_ key", () => {
    expect(refused(() => protectReservedMetadata(null, { staff_kept: 1 }))).toBe(MedusaError.Types.FORBIDDEN)
    expect(protectReservedMetadata(null, { theme: "dark" })).toBeNull()
  })

  it("carries existing staff_ keys over on an ordinary edit, and leaves metadata alone when it is not sent", () => {
    expect(protectReservedMetadata({ theme: "dark" }, { staff_kept: 1, old: 2 })).toEqual({ theme: "dark", staff_kept: 1 })
    expect(protectReservedMetadata(undefined, { staff_kept: 1 })).toBeUndefined()
    expect(protectReservedMetadata({ staffing: "fine", status: "x" }, null)).toEqual({ staffing: "fine", status: "x" })
  })
})
