import { withLabCertified } from "./certified-rows"

// Wraps the strain module's generated writers so every write that carries a certificate fact gets `lab_certified`
// derived from the stored row. Generated service methods are instance properties, so they are wrapped after
// construction. Kept apart from the service class so the wiring can be tested without a database.
// Generated methods read `this` (the container, the repositories), so every base writer is bound to the service
// before the wrapper calls it: a detached call throws a TypeError on every write.

type Row = Record<string, unknown>
type Writer = (data: unknown, sharedContext?: unknown) => Promise<unknown>
type Lister = (filters: unknown, config: unknown, sharedContext?: unknown) => Promise<unknown[]>

export type CertifiedWriterTarget = {
  createStrainProfiles: Writer
  updateStrainProfiles: Writer
  upsertStrainProfiles?: Writer
  listStrainProfiles: Lister
}

const FACT_KEYS = ["data_source", "coa_url", "lab_tested_at"]

const touchesFacts = (row: Row) => FACT_KEYS.some((key) => key in row)

export function installCertifiedWriters(target: CertifiedWriterTarget): void {
  const self = target
  const createBase = self.createStrainProfiles.bind(self)
  const updateBase = self.updateStrainProfiles.bind(self)
  const upsertBase = self.upsertStrainProfiles?.bind(self)

  // Medusa's `{ selector, data }` form applies one `data` to every matched row, so each matched row is expanded
  // into its own id update: its certificate facts can differ from its neighbours'. Shared by update and upsert.
  const deriveForWrite = async (data: unknown, sharedContext: unknown) => {
    const inputs = (Array.isArray(data) ? data : [data]) as Array<Row | undefined>
    const expanded: Row[] = []
    const existingById: Record<string, Row> = {}
    let didExpand = false
    for (const input of inputs) {
      const selector = input?.selector
      const patch = input?.data as Row | undefined
      if (selector && patch && typeof patch === "object" && touchesFacts(patch) && !("lab_certified" in patch)) {
        didExpand = true
        const matched = (await self.listStrainProfiles(selector, { select: ["id", ...FACT_KEYS] }, sharedContext)) as Row[]
        for (const row of matched) {
          existingById[row.id as string] = row
          expanded.push({ id: row.id, ...patch })
        }
      } else if (input) {
        expanded.push(input)
      }
    }

    const idsToRead = expanded
      .filter((r) => typeof r.id === "string" && !(r.id in existingById) && !("lab_certified" in r) && touchesFacts(r))
      .map((r) => r.id as string)
    if (idsToRead.length) {
      const stored = (await self.listStrainProfiles({ id: idsToRead }, { select: ["id", ...FACT_KEYS] }, sharedContext)) as Row[]
      for (const row of stored) existingById[row.id as string] = row
    }

    return { out: withLabCertified(expanded, existingById), keepArray: Array.isArray(data) || didExpand }
  }

  self.createStrainProfiles = async (data, sharedContext) => {
    const rows = (Array.isArray(data) ? data : [data]) as Row[]
    const out = withLabCertified(rows, {})
    return createBase(Array.isArray(data) ? out : out[0], sharedContext)
  }

  self.updateStrainProfiles = async (data, sharedContext) => {
    const { out, keepArray } = await deriveForWrite(data, sharedContext)
    return updateBase(keepArray ? out : out[0], sharedContext)
  }

  // Medusa 2.21's generated service does not expose an upsert for strain profiles today; wrapping one if it is
  // ever added keeps the flag in step with the certificate facts on that write too.
  if (upsertBase) {
    self.upsertStrainProfiles = async (data, sharedContext) => {
      const { out, keepArray } = await deriveForWrite(data, sharedContext)
      return upsertBase(keepArray ? out : out[0], sharedContext)
    }
  }
}
