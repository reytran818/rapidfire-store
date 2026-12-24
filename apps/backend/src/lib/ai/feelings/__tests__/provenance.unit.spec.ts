import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { applyLabChangesStep } from "../../../../workflows/lab-data/steps/apply-lab-changes"
import { buildTemplateRows } from "../../../lab-data/template"
import { product } from "../../../lab-data/__tests__/helpers"
import { parseSheet } from "../../../lab-data/sheet"
import { evaluateRows } from "../../../lab-data/import-rows"

const before = { id: "strp_test", effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_suggested_at: "2026-10-15T00:00:00.000Z", effects_model: "test-model", data_source: "coa_ai" }
async function apply(patch: Record<string, unknown>, dataSource = "manual", feelings?: Record<string, unknown>, profile = before) {
  const container = createMedusaContainer()
  const update = jest.fn(async (rows) => rows)
  container.register(Modules.LOCKING, { resolve: () => ({ execute: async (_keys: unknown, job: () => Promise<unknown>) => job() }) } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [{ id: "prod_test", title: "Example", handle: "example", categories: [], strain_profile: profile }] }) }) } as never)
  container.register("strain", { resolve: () => ({ updateStrainProfiles: update }) } as never)
  const workflow = createWorkflow("test-feelings-provenance", (input: any) => new WorkflowResponse(applyLabChangesStep(input)))
  await workflow(container).run({ input: { items: [{ product_id: "prod_test", patch, feelings }], actor_id: "usr_test", data_source: dataSource } })
  return update.mock.calls[0]?.[0]?.[0]
}

it("exports source and treats imported feelings as staff even if unchanged", () => {
  const p = product("example", { state: { effects: ["happy", "relaxed"] }, meta: { data_source: "coa_ai", updated_by: null, lab_updated_at: null, effects_source: "ai_suggested" } })
  const rows = buildTemplateRows([p], { prefill: true })
  expect(rows[1][rows[0].indexOf("effects_source")]).toBe("ai_suggested")
  const preview = evaluateRows(parseSheet(rows).rows, [p])[0]
  expect(preview.status).toBe("ready")
})

it("staff editing a suggested list clears AI provenance without changing lab source", async () => {
  const row = await apply({ effects: ["happy", "creative"] })
  expect(row).toMatchObject({ effects_source: "staff", effects_suggested_at: null, effects_model: null, data_source: "coa_ai" })
})

it("importing the same feelings changes their source to staff", async () => {
  const row = await apply({ effects: ["happy", "relaxed"] }, "bulk_upload")
  expect(row).toMatchObject({ effects_source: "staff", data_source: "coa_ai" })
})

it("preserves suggestion timestamp precision in profile snapshots", () => {
  const { profileToMeta } = require("../../../lab-data/profile")
  expect(profileToMeta({ effects_source: "ai_suggested", effects_suggested_at: new Date("2026-10-15T00:00:00.123Z") }).effects_suggested_at).toBe("2026-10-15T00:00:00.123Z")
})

it("keeps feelings provenance when a different lab field is edited", async () => {
  const row = await apply({ thc_percentage: 20 })
  expect(row).toMatchObject({ data_source: "manual" })
  expect(row).not.toHaveProperty("effects_source")
  expect(row).not.toHaveProperty("effects_model")
  expect(row).not.toHaveProperty("effects_suggested_at")
})

it("refuses to save a suggestion over feelings entered since the model call", async () => {
  await expect(apply({ effects: ["happy", "relaxed"] }, "manual", {
    effects_source: "ai_suggested", effects_model: "test-model", effects_suggested_at: "2026-10-15T00:00:00.000Z",
  }, { ...before, effects_source: "staff", effects: ["creative"] })).rejects.toBeDefined()
})

it("restores feelings provenance on import rollback even after an unrelated lab edit", () => {
  const { planRollback } = require("../../../lab-data/rollback")
  const { emptyLabState } = require("../../../lab-data/types")
  const action = planRollback([{
    product_id: "prod_test", strain_profile_id: "strp_test", created: false,
    before: { effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_suggested_at: "2026-10-15T00:00:00.000Z", effects_model: "test-model", lab_updated_at: "2026-10-15T00:00:00.000Z" },
    after: { effects: ["creative"], effects_source: "staff", effects_suggested_at: null, effects_model: null, lab_updated_at: "2026-10-15T01:00:00.000Z" },
  }], new Map([["strp_test", {
    state: { ...emptyLabState(), effects: ["creative"], thc_percentage: 20 },
    meta: { data_source: "manual", updated_by: "usr_test", lab_updated_at: "2026-10-15T02:00:00.000Z", effects_source: "staff", effects_suggested_at: null, effects_model: null },
    only_lab_data: false,
  }]]))[0]
  expect(action.set).toMatchObject({ effects: ["happy", "relaxed"], effects_source: "ai_suggested", effects_model: "test-model", effects_suggested_at: "2026-10-15T00:00:00.000Z" })
  expect(action.set).not.toHaveProperty("lab_updated_at")
})


it("invalidates saved AI feelings on a strain-only edit", async () => {
  const row = await apply({ strain_type: "sativa" }, "manual", undefined, { ...before, strain_type: "hybrid" } as typeof before)
  expect(row).toMatchObject({ strain_type: "sativa", effects: [], effects_source: "staff", effects_model: null, effects_suggested_at: null })
})
