/** Postgres unique violation (23505) however the driver wrapped it. */
export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string; cause?: { code?: string } } | null
  if (!e) {
    return false
  }
  if (e.code === "23505" || e.cause?.code === "23505") {
    return true
  }
  return /duplicate key|unique constraint|already exists/i.test(e.message ?? "")
}
