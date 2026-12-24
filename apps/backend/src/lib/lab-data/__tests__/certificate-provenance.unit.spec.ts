import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { applyLabChangesStep } from "../../../workflows/lab-data/steps/apply-lab-changes"
import { dataSourceAfterEdit } from "../agent-signals"

let n = 0
async function apply(profile: Record<string, unknown>, patch: Record<string, unknown>, dataSource: string) {
  const container = createMedusaContainer()
  const update = jest.fn(async (rows) => rows)
  container.register(Modules.LOCKING, { resolve: () => ({ execute: async (_k: unknown, job: () => Promise<unknown>) => job() }) } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [{ id: "prod_test", title: "Example", handle: "example", categories: [], strain_profile: { id: "strp_test", ...profile } }] }) }) } as never)
  container.register("strain", { resolve: () => ({ updateStrainProfiles: update }) } as never)
  const workflow = createWorkflow(`test-cert-provenance-${n++}`, (input: any) => new WorkflowResponse(applyLabChangesStep(input)))
  const { result } = await workflow(container).run({ input: { items: [{ product_id: "prod_test", patch }], actor_id: "usr_test", data_source: dataSource } })
  return { row: update.mock.calls[0]?.[0]?.[0], result }
}

describe("certificate provenance on the write step", () => {
  it("a certificate reading whose potency equals the hand-typed values restamps manual to coa_ai", async () => {
    const { row, result } = await apply({ data_source: "manual", thc_percentage: 24.1 }, { thc_percentage: 24.1 }, "coa_ai")
    expect(row).toMatchObject({ data_source: "coa_ai" })
    expect(result.unchanged).toEqual([])
  })
  it("a reading identical to a coa_ai product is still unchanged", async () => {
    const { row, result } = await apply({ data_source: "coa_ai", thc_percentage: 24.1 }, { thc_percentage: 24.1 }, "coa_ai")
    expect(row).toBeUndefined()
    expect(result.unchanged).toEqual(["prod_test"])
  })
  it("a hand edit of the certificate link, date and batch ends coa_ai", async () => {
    const { row } = await apply({ data_source: "coa_ai", thc_percentage: 24.1, coa_url: "https://example.com/a.pdf" }, { coa_url: "https://example.com/b.pdf", lab_tested_at: "2026-01-02", lab_batch_id: "B2" }, "manual")
    expect(row).toMatchObject({ data_source: "manual" })
  })
  it("a bulk import of only link and date ends coa_ai", async () => {
    const { row } = await apply({ data_source: "coa_ai", thc_percentage: 24.1 }, { coa_url: "https://example.com/b.pdf", lab_tested_at: "2026-01-02" }, "bulk_upload")
    expect(row).toMatchObject({ data_source: "bulk_upload" })
  })
  it("typing a link and date by hand on an unverified (null source) product stamps manual", async () => {
    const { row } = await apply({ data_source: null, thc_percentage: 20 }, { coa_url: "https://example.com/b.pdf", lab_tested_at: "2026-01-02" }, "manual")
    expect(row).toMatchObject({ data_source: "manual" })
  })
  it("a reading applied with only a changed identity field does not certify hand-typed numbers", async () => {
    const { row } = await apply({ data_source: "manual", thc_percentage: 30 }, { lab_batch_id: "B9" }, "coa_ai")
    expect(row).toMatchObject({ data_source: "manual" })
  })
  it("a reading applied with only an equal identity field does not certify hand-typed numbers", async () => {
    const { row, result } = await apply({ data_source: "manual", thc_percentage: 30, lab_name: "Lab A" }, { lab_name: "Lab A" }, "coa_ai")
    expect(row).toBeUndefined()
    expect(result.unchanged).toEqual(["prod_test"])
  })
  it("a partial potency tick does not certify the unticked stored number", async () => {
    const { row } = await apply({ data_source: "manual", thc_percentage: 30, cbd_percentage: 1 }, { thc_percentage: 24 }, "coa_ai")
    expect(row).toMatchObject({ data_source: "manual" })
  })
  it("a tick covering every stored potency number certifies", async () => {
    const { row } = await apply({ data_source: "manual", thc_percentage: 30, cbd_percentage: 1 }, { thc_percentage: 24, cbd_percentage: 1 }, "coa_ai")
    expect(row).toMatchObject({ data_source: "coa_ai" })
  })
  it.each([
    ["coa_url", "https://example.com/new.pdf"],
    ["lab_tested_at", "2026-01-02"],
    ["lab_batch_id", "New batch"],
    ["lab_name", "New lab"],
  ])("a new certificate %s must recheck every previously certified potency number", async (field, value) => {
    const profile = { data_source: "coa_ai", thc_percentage: 24.1, cbd_percentage: 1 }
    const identity = { [field]: value }
    expect((await apply(profile, identity, "coa_ai")).row).toMatchObject({ data_source: "manual" })
    expect((await apply(profile, { ...identity, thc_percentage: 22 }, "coa_ai")).row).toMatchObject({ data_source: "manual" })
    // Equal numbers count when explicitly ticked from the new reading.
    expect((await apply(profile, { ...identity, thc_percentage: 24.1, cbd_percentage: 1 }, "coa_ai")).row).toMatchObject({ data_source: "coa_ai" })
  })
  it("keeps the same certificate's provenance when only a subset of its numbers is reread", async () => {
    const { row } = await apply({ data_source: "coa_ai", thc_percentage: 24.1, cbd_percentage: 1, lab_name: "Same lab" }, { lab_name: "Same lab", thc_percentage: 22 }, "coa_ai")
    expect(row).toMatchObject({ data_source: "coa_ai" })
  })
  it("a terpene fix keeps coa_ai", async () => {
    const { row } = await apply({ data_source: "coa_ai", terpenes: [] }, { terpenes: ["myrcene"] }, "manual")
    expect(row).toMatchObject({ data_source: "coa_ai" })
  })
})

describe("dataSourceAfterEdit", () => {
  it("restamps for every potency and certificate identity field", () => {
    for (const f of ["potency_unit", "thc_percentage", "thc_mg_total", "coa_url", "lab_tested_at", "lab_batch_id", "lab_name"] as const) {
      expect(dataSourceAfterEdit("coa_ai", "manual", [f])).toBe("manual")
      expect(dataSourceAfterEdit(null, "bulk_upload", [f])).toBe("bulk_upload")
    }
  })
  it("leaves terpenes, effects and strain type alone", () => {
    for (const f of ["terpenes", "effects", "strain_type"] as const) {
      expect(dataSourceAfterEdit("coa_ai", "manual", [f])).toBe("coa_ai")
    }
  })
  it("a reading carrying unchanged evidence restamps, a hand edit carrying it does not", () => {
    expect(dataSourceAfterEdit("manual", "coa_ai", [], ["thc_percentage"])).toBe("coa_ai")
    expect(dataSourceAfterEdit("coa_ai", "manual", [], ["thc_percentage"])).toBe("coa_ai")
  })
  it("identity fields alone never certify; a partial potency cover stamps manual", () => {
    expect(dataSourceAfterEdit("manual", "coa_ai", ["lab_batch_id"], ["lab_batch_id"])).toBe("manual")
    expect(dataSourceAfterEdit(null, "coa_ai", [], ["coa_url"])).toBe(null)
    expect(dataSourceAfterEdit("manual", "coa_ai", ["thc_percentage"], ["thc_percentage"], ["thc_percentage", "cbd_percentage"])).toBe("manual")
  })
})
