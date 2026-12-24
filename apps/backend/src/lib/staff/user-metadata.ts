import { MedusaError } from "@medusajs/framework/utils"

// User metadata is writable by the account itself (POST /admin/users/<own id> is open to every role) and by owners.
// Staff state never lives there (invite acceptance is in the staff module's own table), but every `staff_` key is
// reserved anyway, so no client can forge or clear something that looks like staff state.

export const RESERVED_METADATA_PREFIX = "staff_"

const reserved = (key: string) => key.toLowerCase().startsWith(RESERVED_METADATA_PREFIX)

export const STAFF_METADATA_REFUSAL = "Staff fields on an account can only be changed by the store, not through this request."

/**
 * The metadata to write for a client update, given the account's current metadata. Refuses (403) a body that names any
 * reserved key, or a full replacement (`metadata: null`) that would clear one; otherwise carries the current reserved
 * values over, so neither a merge nor a replacement can drop them.
 */
export function protectReservedMetadata(
  next: Record<string, unknown> | null | undefined,
  current: Record<string, unknown> | null | undefined
): Record<string, unknown> | null | undefined {
  if (next === undefined) return undefined
  const kept = Object.fromEntries(Object.entries(current ?? {}).filter(([key]) => reserved(key)))
  if (next === null) {
    if (Object.keys(kept).length) throw new MedusaError(MedusaError.Types.FORBIDDEN, STAFF_METADATA_REFUSAL)
    return null
  }
  if (typeof next !== "object" || Array.isArray(next)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "metadata must be an object")
  }
  if (Object.keys(next).some(reserved)) throw new MedusaError(MedusaError.Types.FORBIDDEN, STAFF_METADATA_REFUSAL)
  return { ...next, ...kept }
}
