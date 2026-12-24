import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { installFeelingsWriteGuards, withFeelingsWriteLock } from "../../../lib/ai/feelings/write-guard"
import { planImportRollbackStep, executeImportRollbackStep } from "../steps/import-steps"

// Run the actual step handlers without starting the workflow engine or database.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, handler: unknown) => handler,
  StepResponse: class {
    constructor(public result: unknown, public compensation: unknown) {}
  },
}))
jest.mock("@medusajs/medusa/core-flows", () => ({}))

type Row = Record<string, any>
const plan = planImportRollbackStep as unknown as (input: Row, context: Row) => Promise<Row>
const execute = executeImportRollbackStep as unknown as (input: Row, context: Row) => Promise<Row>

function fixture(created = false) {
  const profile: Row = { id: "profile", thc_percentage: 20, cbd_percentage: 2, data_source: "bulk_upload" }
  const changes = [{
    product_id: "product", strain_profile_id: "profile", created,
    before: { thc_percentage: created ? null : 30, cbd_percentage: created ? null : 1 },
    after: { thc_percentage: 20, cbd_percentage: 2 },
  }]
  const product = { id: "product", title: "Example flower", handle: "flower", categories: [], strain_profile: profile }
  const container = createMedusaContainer()
  const tails = new Map<string, Promise<void>>()
  let groundingHeld = false
  const locking = { execute: async (keys: unknown, job: () => Promise<unknown>) => {
    const key = JSON.stringify(keys)
    const prior = tails.get(key) ?? Promise.resolve()
    let release!: () => void
    tails.set(key, new Promise<void>((resolve) => { release = resolve }))
    await prior
    if (key.includes("lab-data:grounding")) groundingHeld = true
    try { return await job() } finally {
      if (key.includes("lab-data:grounding")) groundingHeld = false
      release()
    }
  } }
  const readsUnderLock: boolean[] = []
  const service = {
    retrieveLabImport: async () => ({ id: "import", status: "applied", changes }),
    listStrainProfiles: jest.fn(async () => {
      readsUnderLock.push(groundingHeld)
      return [structuredClone(profile)]
    }),
    updateStrainProfiles: jest.fn(async (rows: Row | Row[]) => {
      for (const patch of Array.isArray(rows) ? rows : [rows]) Object.assign(profile, patch)
    }),
    deleteStrainProfiles: jest.fn(async () => undefined),
  }
  const links = { create: jest.fn(), dismiss: jest.fn(), delete: jest.fn() }
  container.register("strain", { resolve: () => service } as never)
  container.register(Modules.PRODUCT, { resolve: () => ({}) } as never)
  container.register(Modules.LOCKING, { resolve: () => locking } as never)
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => links } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [structuredClone(product)] }) }) } as never)
  const deleteStrainProfiles = service.deleteStrainProfiles
  const dismissLink = links.dismiss
  installFeelingsWriteGuards(container)
  return { container, profile, service, deleteStrainProfiles, dismissLink, readsUnderLock }
}

it("keeps a staff potency edit made after planning and reports that field as a conflict", async () => {
  const f = fixture()
  const planned = await plan({ import_id: "import" }, { container: f.container })
  await f.service.updateStrainProfiles({ id: "profile", thc_percentage: 21, data_source: "manual" })
  f.readsUnderLock.length = 0

  const result = await execute(planned.result, { container: f.container })

  expect(f.profile).toMatchObject({ thc_percentage: 21, cbd_percentage: 1, data_source: "manual" })
  expect(result.result).toEqual([expect.objectContaining({ outcome: "restore", restored: ["cbd_percentage"], conflicts: ["thc_percentage"] })])
  expect(f.readsUnderLock.length).toBeGreaterThan(0)
  expect(f.readsUnderLock.every(Boolean)).toBe(true)
})

it("keeps an import-created profile edited after a delete was planned", async () => {
  const f = fixture(true)
  const planned = await plan({ import_id: "import" }, { container: f.container })
  await f.service.updateStrainProfiles({ id: "profile", thc_percentage: 21, cbd_percentage: 3 })

  await expect(execute(planned.result, { container: f.container })).rejects.toThrow("every product was edited after the import")

  expect(f.profile).toMatchObject({ thc_percentage: 21, cbd_percentage: 3 })
  expect(f.deleteStrainProfiles).not.toHaveBeenCalled()
  expect(f.dismissLink).not.toHaveBeenCalled()
})

it("waits for an in-flight staff save before reading and recomputing the rollback", async () => {
  const f = fixture()
  const planned = await plan({ import_id: "import" }, { container: f.container })
  let release!: () => void
  let entered!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  const observed = new Promise<void>((resolve) => { entered = resolve })
  const staffSave = withFeelingsWriteLock(f.container, async () => {
    entered()
    await paused
    await f.service.updateStrainProfiles({ id: "profile", thc_percentage: 21 })
  })
  await observed
  const rollback = execute(planned.result, { container: f.container })
  await new Promise<void>((resolve) => setImmediate(resolve))
  release()
  const [, result] = await Promise.all([staffSave, rollback])

  expect(f.profile).toMatchObject({ thc_percentage: 21, cbd_percentage: 1 })
  expect(result.result[0].conflicts).toEqual(["thc_percentage"])
})

it.each([false, true])("still restores an untouched import, created=%s", async (created) => {
  const f = fixture(created)
  const planned = await plan({ import_id: "import" }, { container: f.container })
  const result = await execute(planned.result, { container: f.container })
  expect(result.result).toEqual([expect.objectContaining({ outcome: created ? "delete_profile" : "restore", conflicts: [] })])
  if (created) {
    expect(f.deleteStrainProfiles).toHaveBeenCalledWith(["profile"])
    expect(f.dismissLink).toHaveBeenCalled()
  } else {
    expect(f.profile).toMatchObject({ thc_percentage: 30, cbd_percentage: 1 })
  }
})

it("retains a profile with non-lab data added after the initial import read", async () => {
  const f = fixture(true)
  const planned = await plan({ import_id: "import" }, { container: f.container })
  await f.service.updateStrainProfiles({ id: "profile", lineage: "Example A x Example B" })
  const result = await execute(planned.result, { container: f.container })
  expect(result.result[0].outcome).toBe("restore")
  expect(f.profile).toMatchObject({ lineage: "Example A x Example B", thc_percentage: null, cbd_percentage: null })
  expect(f.deleteStrainProfiles).not.toHaveBeenCalled()
})
