import StrainModuleService from "../service"

// The real StrainModuleService, built over a fake container: Medusa's generated methods run for real (their own
// `this` use, the decorators and the wrapper), and only the repository layer is replaced. This is the path a
// lab apply, an undo or a catalog sync takes, so a wrapper that detaches `this` fails here, not in production.

type Row = Record<string, unknown>

const COA = "https://lab.example.com/c.pdf"

function realStrainService(stored: Row[]) {
  const writes: Array<{ method: string; input: unknown }> = []
  const matches = (row: Row, filters: Row) =>
    Object.entries(filters).every(([key, want]) =>
      Array.isArray(want) ? want.includes(row[key]) : row[key] === want
    )
  const repository = {
    create: async (data: unknown) => {
      writes.push({ method: "create", input: data })
      return Array.isArray(data) ? data.map((d) => ({ id: "sp_new", ...(d as Row) })) : { id: "sp_new", ...(data as Row) }
    },
    update: async (data: unknown) => {
      writes.push({ method: "update", input: data })
      return Array.isArray(data) ? data : [data]
    },
    list: async (filters: Row) => stored.filter((row) => matches(row, filters)),
  }
  const container = {
    baseRepository: { getFreshManager: () => ({}), serialize: async (value: unknown) => value },
    strainProfileService: repository,
  }
  const service = new StrainModuleService(container as never) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  return { service, writes }
}

describe("StrainModuleService certificate writers (real class)", () => {
  it("runs the generated create with lab_certified derived from the certificate facts", async () => {
    const { service, writes } = realStrainService([])
    await service.createStrainProfiles({ data_source: "coa_ai", coa_url: COA, lab_tested_at: "2026-09-01" })
    expect(writes.at(-1)).toEqual({
      method: "create",
      input: { data_source: "coa_ai", coa_url: COA, lab_tested_at: "2026-09-01", lab_certified: true },
    })
  })

  it("runs the generated update by id with lab_certified cleared by a hand edit", async () => {
    const { service, writes } = realStrainService([
      { id: "sp_1", data_source: "coa_ai", coa_url: COA, lab_tested_at: "2026-09-01" },
    ])
    await service.updateStrainProfiles({ id: "sp_1", data_source: "manual" })
    expect(writes.at(-1)).toEqual({ method: "update", input: { id: "sp_1", data_source: "manual", lab_certified: false } })
  })

  it("runs the generated update for a selector, one row at a time, from each row's own facts", async () => {
    const { service, writes } = realStrainService([
      { id: "sp_1", data_source: null, coa_url: COA, lab_tested_at: "2026-09-01", handle: "h" },
      { id: "sp_2", data_source: null, coa_url: null, lab_tested_at: null, handle: "h" },
    ])
    await service.updateStrainProfiles({ selector: { handle: "h" }, data: { lab_tested_at: "2026-09-03" } })
    expect(writes.at(-1)).toEqual({
      method: "update",
      input: [
        { id: "sp_1", lab_tested_at: "2026-09-03", lab_certified: true },
        { id: "sp_2", lab_tested_at: "2026-09-03", lab_certified: false },
      ],
    })
  })
})
