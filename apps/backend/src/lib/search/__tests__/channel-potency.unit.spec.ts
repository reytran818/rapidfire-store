import { buildSnapshot, resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import { smartSearch, potencyAvailable, visibleVocabulary } from "../smart-search"
import { loadLimits } from "../rate-limit"
import { MemoryStore } from "../store"
import { lightRows, searchRow } from "./fixtures"

afterEach(() => resetCatalogForTesting())

it("does not borrow another channel's certified THC coverage or explanation", async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...lightRows()[0], product_id: `p${i}`,
    sales_channel_ids: [i < 10 ? "sc_a" : "sc_b"],
    thc: i < 10 ? null : 25,
  }))
  const snapshot = buildSnapshot(rows)
  setSnapshotForTesting(snapshot)
  expect(potencyAvailable(snapshot.vocab)).toBe(true)
  expect(visibleVocabulary(snapshot, ["sc_a"]).potency).toEqual({ with_data: 0, total: 10 })
  expect(potencyAvailable(visibleVocabulary(snapshot, ["sc_b"]))).toBe(true)
  const result = await smartSearch({
    db: { raw: async () => ({ rows: [searchRow({ title: "Flower", price: 20 }, [], { thc: null })] }) },
    store: new MemoryStore(), limits: loadLimits({}),
  }, { q: "strong flower", mode: "auto", limit: 24, ip: "", salesChannelIds: ["sc_a"] })
  expect(result.filters.sort).toBe("popular")
  expect(result.explanation).toContain("No potency data yet")
  expect(result.explanation).not.toContain("highest THC")
})
