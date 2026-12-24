import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { createMedusaContainer } from "@medusajs/framework/utils"
import { prepareSingleEdit } from "../prepare-edit"
import { applyLabChangesStep, type ApplyLabChangesInput } from "../steps/apply-lab-changes"
import { loadProducts, toProductRecord } from "../load-products"
import type { LabPatch } from "../../../lib/lab-data/types"

// Deterministic serialization of the existing write boundary, with fresh reads inside it.
jest.mock("../../../lib/ai/feelings/write-guard", () => {
  let tail = Promise.resolve()
  return { withFeelingsWriteLock: (_scope: unknown, job: () => Promise<unknown>) => {
    const work = tail.then(job)
    tail = work.then(() => undefined, () => undefined)
    return work
  } }
})
jest.mock("../load-products", () => ({ ...jest.requireActual("../load-products"), loadProducts: jest.fn() }))

const workflow = createWorkflow("test-concurrent-lab-edit", (input: ApplyLabChangesInput) => new WorkflowResponse(applyLabChangesStep(input)))

it.each<[Record<string, unknown>, LabPatch, LabPatch, RegExp]>([
  [{ potency_unit: "percent", thc_percentage: 20, cbd_percentage: 10 }, { thc_percentage: 60 }, { cbd_percentage: 50 }, /more than 100/],
  [{ potency_unit: "mg", thc_mg_per_unit: 10, thc_mg_total: 100 }, { thc_mg_per_unit: 80 }, { thc_mg_total: 50 }, /larger than/],
])("revalidates independently valid concurrent edits against the state inside the lock: %j", async (initial, first, second, message) => {
  const profile: Record<string, unknown> = { id: "strp_test", ...initial }
  const update = jest.fn(async (rows: Record<string, unknown>[]) => { rows.forEach((row) => Object.assign(profile, row)); return rows })
  const container = createMedusaContainer()
  container.register("strain", { resolve: () => ({ updateStrainProfiles: update }) } as never)
  jest.mocked(loadProducts).mockImplementation(async () => [toProductRecord({ id: "prod_test", title: "Synthetic fixture", handle: "synthetic-fixture", strain_profile: { ...profile } }, null)])

  // Both validations see the original state, exactly as two concurrent PATCH workflows can.
  const prepared = await Promise.all([first, second].map((values) => prepareSingleEdit(container, "prod_test", values)))
  expect(prepared.map((edit) => edit.errors)).toEqual([[], []])
  const results = await Promise.allSettled(prepared.map((edit) => workflow(container).run({ input: {
    items: [{ product_id: "prod_test", patch: edit.patch }], actor_id: null, data_source: "manual",
  } })))
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"])
  expect((results[1] as PromiseRejectedResult).reason.message).toMatch(message)
  expect(update).toHaveBeenCalledTimes(1)
  expect(profile).toMatchObject({ ...initial, ...first })
})
