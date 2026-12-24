import { createHash } from "node:crypto"

// Stored in the existing email column. A manual hash suppression is never lifted by double opt-in.
// Keep this namespace stable: every sender must find the same tombstone later, independent of key rotation.
export function suppressionHash(email: string): string {
  return `sha256:${createHash("sha256").update(`rapidfire-erasure:${email.trim().toLowerCase()}`).digest("hex")}`
}

export async function erasureBlocksEmail(container: { resolve(key: string): any }, email: string): Promise<boolean> {
  try {
    const rows = await container.resolve("emailLifecycle").listEmailSuppressions({ email: suppressionHash(email) }, { take: 1, withDeleted: true })
    return rows.length > 0
  } catch {
    // An unavailable suppression list must never allow a send or expose a query value in the sender's log.
    throw new Error("Email suppression unavailable")
  }
}
