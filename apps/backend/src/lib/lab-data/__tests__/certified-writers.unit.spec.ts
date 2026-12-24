import { installCertifiedWriters } from "../certified-writers"

type Row = Record<string, unknown>

const COA = "https://lab.example.com/c.pdf"

// A stand-in for the strain module. Like Medusa's generated methods it reads `this` (the container and
// repositories), so every writer throws unless it is called on the service it belongs to. `list` applies plain
// equality (arrays mean "one of"); the writers record what the wrapper handed to them.
function fakeStrainService(stored: Row[]) {
  const calls: Array<{ method: string; input: unknown }> = []
  const matches = (row: Row, filters: Row) =>
    Object.entries(filters).every(([key, want]) =>
      Array.isArray(want) ? want.includes(row[key]) : row[key] === want
    )
  const onlyOnItself = (self: unknown) => {
    if (self !== service) throw new TypeError("generated strain writer called without its service")
  }
  const service = {
    async createStrainProfiles(this: unknown, input: unknown) {
      onlyOnItself(this)
      calls.push({ method: "create", input })
      return input
    },
    async updateStrainProfiles(this: unknown, input: unknown) {
      onlyOnItself(this)
      calls.push({ method: "update", input })
      return input
    },
    async upsertStrainProfiles(this: unknown, input: unknown) {
      onlyOnItself(this)
      calls.push({ method: "upsert", input })
      return input
    },
    listStrainProfiles: async (filters: Row) => stored.filter((row) => matches(row, filters)),
  }
  installCertifiedWriters(service)
  return { service, calls }
}

const lastUpdate = (calls: Array<{ method: string; input: unknown }>) =>
  calls.filter((c) => c.method === "update").at(-1)?.input

describe("installCertifiedWriters", () => {
  it("derives lab_certified on an update by id, keeping the stored source", async () => {
    const { service, calls } = fakeStrainService([
      { id: "sp_1", data_source: "coa_ai", coa_url: COA, lab_tested_at: "2026-09-01" },
    ])
    await service.updateStrainProfiles({ id: "sp_1", lab_tested_at: "2026-09-02" })
    expect(lastUpdate(calls)).toEqual({ id: "sp_1", lab_tested_at: "2026-09-02", lab_certified: true })
  })

  it("derives lab_certified on a selector update, so a hand edit clears it", async () => {
    // Medusa applies `data` to every row the selector matches; this write moves the row to a hand edit.
    const { service, calls } = fakeStrainService([
      { id: "sp_1", data_source: "coa_ai", coa_url: COA, lab_tested_at: "2026-09-01", handle: "a" },
      { id: "sp_2", data_source: "manual", coa_url: null, lab_tested_at: null, handle: "a" },
    ])
    await service.updateStrainProfiles({ selector: { handle: "a" }, data: { data_source: "manual" } })
    expect(lastUpdate(calls)).toEqual([
      { id: "sp_1", data_source: "manual", lab_certified: false },
      { id: "sp_2", data_source: "manual", lab_certified: false },
    ])
  })

  it("computes each selector row from its own stored facts", async () => {
    const { service, calls } = fakeStrainService([
      { id: "sp_1", data_source: null, coa_url: COA, lab_tested_at: "2026-09-01", handle: "b" },
      { id: "sp_2", data_source: null, coa_url: null, lab_tested_at: null, handle: "b" },
    ])
    await service.updateStrainProfiles({ selector: { handle: "b" }, data: { lab_tested_at: "2026-09-03" } })
    expect(lastUpdate(calls)).toEqual([
      { id: "sp_1", lab_tested_at: "2026-09-03", lab_certified: true },
      { id: "sp_2", lab_tested_at: "2026-09-03", lab_certified: false },
    ])
  })

  it("passes a selector update through untouched when it writes no certificate fact", async () => {
    const { service, calls } = fakeStrainService([{ id: "sp_1", data_source: "manual", handle: "c" }])
    const input = { selector: { handle: "c" }, data: { effects: ["relaxed"] } }
    await service.updateStrainProfiles(input)
    expect(lastUpdate(calls)).toEqual(input)
  })

  it("passes a selector update through untouched when the caller sets lab_certified itself", async () => {
    const { service, calls } = fakeStrainService([{ id: "sp_1", data_source: "manual", handle: "d" }])
    const input = { selector: { handle: "d" }, data: { data_source: "coa_ai", lab_certified: true } }
    await service.updateStrainProfiles(input)
    expect(lastUpdate(calls)).toEqual(input)
  })

  it("keeps the single-object and array shapes that the callers already use", async () => {
    const { service, calls } = fakeStrainService([{ id: "sp_1", data_source: "coa_ai" }])
    await service.updateStrainProfiles({ id: "sp_1", data_source: "manual" })
    expect(lastUpdate(calls)).toEqual({ id: "sp_1", data_source: "manual", lab_certified: false })
    await service.updateStrainProfiles([{ id: "sp_1", data_source: "coa_ai" }])
    expect(lastUpdate(calls)).toEqual([{ id: "sp_1", data_source: "coa_ai", lab_certified: true }])
  })

  it("derives lab_certified on create", async () => {
    const { service, calls } = fakeStrainService([])
    await service.createStrainProfiles({ data_source: "coa_ai" })
    expect(calls.at(-1)).toEqual({ method: "create", input: { data_source: "coa_ai", lab_certified: true } })
  })

  it("keeps the wrapped methods on the object it was given", () => {
    const { service } = fakeStrainService([])
    expect(typeof service.updateStrainProfiles).toBe("function")
    expect(typeof service.createStrainProfiles).toBe("function")
  })

  it("derives lab_certified on an upsert too, so no certificate fact can skip the flag", async () => {
    const { service, calls } = fakeStrainService([
      { id: "sp_1", data_source: "coa_ai", coa_url: COA, lab_tested_at: "2026-09-01" },
    ])
    await service.upsertStrainProfiles({ id: "sp_1", data_source: "manual" })
    expect(calls.at(-1)).toEqual({ method: "upsert", input: { id: "sp_1", data_source: "manual", lab_certified: false } })
  })
})
