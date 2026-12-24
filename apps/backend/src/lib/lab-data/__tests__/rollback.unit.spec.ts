import { planRollback, type AppliedChange, type CurrentProfile } from "../rollback"
import { emptyLabState } from "../types"

const META_AFTER: Record<"data_source" | "updated_by" | "lab_updated_at", string | null> = { data_source: "bulk_upload", updated_by: "user_1", lab_updated_at: "2026-10-11T10:00:00.000Z" }
const META_BEFORE: Record<"data_source" | "updated_by" | "lab_updated_at", string | null> = { data_source: null, updated_by: null, lab_updated_at: null }

function current(state: Record<string, unknown>, meta = META_AFTER, only_lab_data = true): CurrentProfile {
  return {
    state: { ...emptyLabState(), ...state } as CurrentProfile["state"],
    meta,
    only_lab_data,
  }
}

const updated: AppliedChange = {
  product_id: "prod_1",
  strain_profile_id: "sp_1",
  created: false,
  before: { thc_percentage: 20, effects: ["relaxed"], ...META_BEFORE },
  after: { thc_percentage: 24.1, effects: [], ...META_AFTER },
}

const created: AppliedChange = {
  product_id: "prod_2",
  strain_profile_id: "sp_2",
  created: true,
  before: { thc_percentage: null, ...META_BEFORE },
  after: { thc_percentage: 18, ...META_AFTER },
}

describe("planRollback", () => {
  it("restores every field that still holds the imported value", () => {
    const [action] = planRollback([updated], new Map([["sp_1", current({ thc_percentage: 24.1, effects: [] })]]))
    expect(action).toMatchObject({
      kind: "restore",
      restored: ["thc_percentage", "effects"],
      conflicts: [],
      set: {
        thc_percentage: 20,
        effects: ["relaxed"],
        data_source: null,
        updated_by: null,
        lab_updated_at: null,
      },
    })
  })

  it("does not overwrite fields edited after the import", () => {
    const [action] = planRollback(
      [updated],
      new Map([["sp_1", current({ thc_percentage: 30, effects: [] })]])
    )
    expect(action).toMatchObject({ kind: "restore", restored: ["effects"], conflicts: ["thc_percentage"] })
    if (action.kind === "restore") {
      expect(action.set).toHaveProperty("effects")
      expect(action.set).not.toHaveProperty("thc_percentage")
    }
  })

  it("keeps the bookkeeping columns when someone else edited the profile since", () => {
    const edited = { ...META_AFTER, updated_by: "user_2" }
    const [action] = planRollback([updated], new Map([["sp_1", current({ thc_percentage: 24.1, effects: [] }, edited)]]))
    if (action.kind !== "restore") throw new Error("expected restore")
    expect(action.set).not.toHaveProperty("updated_by")
  })

  it("skips when everything was edited since", () => {
    const [action] = planRollback([updated], new Map([["sp_1", current({ thc_percentage: 1, effects: ["x"] })]]))
    expect(action).toMatchObject({ kind: "skip", conflicts: ["thc_percentage", "effects"] })
  })

  it("deletes a profile the import created when nothing else lives on it", () => {
    const [action] = planRollback([created], new Map([["sp_2", current({ thc_percentage: 18 })]]))
    expect(action).toMatchObject({ kind: "delete_profile", strain_profile_id: "sp_2" })
  })

  it("keeps a created profile that has other data, but clears the imported fields", () => {
    const [action] = planRollback([created], new Map([["sp_2", current({ thc_percentage: 18 }, META_AFTER, false)]]))
    expect(action).toMatchObject({ kind: "restore", restored: ["thc_percentage"] })
  })

  it("keeps a created profile that gained other lab fields", () => {
    const [action] = planRollback([created], new Map([["sp_2", current({ thc_percentage: 18, lab_name: "Added later" })]]))
    expect(action.kind).toBe("restore")
  })

  it("skips profiles that no longer exist", () => {
    const [action] = planRollback([updated], new Map())
    expect(action).toMatchObject({ kind: "skip", reason: expect.stringMatching(/no longer exists/) })
  })

  it("is a no-op the second time round", () => {
    const afterRollback = current({ thc_percentage: 20, effects: ["relaxed"] }, META_BEFORE)
    const [action] = planRollback([updated], new Map([["sp_1", afterRollback]]))
    expect(action.kind).toBe("skip")
  })
})
