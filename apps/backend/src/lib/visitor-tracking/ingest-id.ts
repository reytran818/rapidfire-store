import { randomBytes } from "node:crypto"

/** A random row id with a short type prefix ("vev_...", "ipi_..."). */
export const newId = (prefix: string) => `${prefix}_${randomBytes(13).toString("hex")}`
