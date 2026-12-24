import { evaluateCatalogHealth, HEALTH_FLAGS, type HealthProduct } from "../evaluate"
import { buildSnapshot, withChanges } from "../history"
import { recordWeeklySnapshot } from "../snapshot"
import weeklyJob from "../../../jobs/weekly-catalog-health-snapshot"
import { loadHealthProducts } from "../load"
import { weekKey } from "../../forecasting/brief"

jest.mock("../load", () => ({ loadHealthProducts: jest.fn() }))

const product = (over: Partial<HealthProduct> = {}): HealthProduct => ({
  id: "p", handle: "p", title: "P", status: "published", thumbnail: null, images: [], brand: null, category_count: 0,
  variants: [], lab_applicable: false, coa_backed: false, effects_ai_suggested: false, has_description: true, in_sales_channel: true, ...over,
})
const zero = () => Object.fromEntries(HEALTH_FLAGS.map((f) => [f, 0]))
const row = (week_key: string, issues: number, summary: Record<string, number> = {}) => ({
  week_key, taken_at: new Date("2026-10-12T16:00:00Z"), published_checked: 100, published_with_issues: issues, draft_checked: 4, draft_with_issues: 2,
  summary: { ...zero(), ...summary } as never,
})

describe("history", () => {
  it("a snapshot holds counts only: no ids, titles or handles", () => {
    const published = evaluateCatalogHealth([product({ id: "prod_secret", title: "Secret Title" })])
    const snap = buildSnapshot(published, evaluateCatalogHealth([product({ status: "draft" })], { status: "draft" }), "2026-10-12", new Date("2026-10-12T16:00:00Z"))
    expect(JSON.stringify(snap)).not.toMatch(/prod_secret|Secret Title/)
    expect(snap).toMatchObject({ week_key: "2026-10-12", published_checked: 1, published_with_issues: 1, draft_checked: 1 })
  })
  it("orders newest first and gives each week its change against the one before; the oldest has none", () => {
    const history = withChanges([row("2026-10-05", 40, { no_thumbnail: 10 }), row("2026-10-19", 25, { no_thumbnail: 4 }), row("2026-10-12", 31, { no_thumbnail: 7 })])
    expect(history.map((h) => h.week_key)).toEqual(["2026-10-19", "2026-10-12", "2026-10-05"])
    expect(history[0].change).toMatchObject({ published_with_issues: -6, summary: { no_thumbnail: -3 } })
    expect(history[1].change?.published_with_issues).toBe(-9)
    expect(history[2].change).toBeNull()
  })
  it("a flag added after an old row was stored counts as 0 there", () => {
    const old = { ...row("2026-10-05", 5), summary: { no_thumbnail: 5 } as never }
    const [latest] = withChanges([old, row("2026-10-12", 5, { not_in_sales_channel: 3 })])
    expect(latest.change?.summary.not_in_sales_channel).toBe(3)
  })
})

describe("recordWeeklySnapshot and the job", () => {
  const MONDAY_NOON_LA = Date.parse("2026-10-19T19:30:00Z") // 12:30 Monday, Los Angeles
  const SATURDAY = Date.parse("2026-10-17T19:30:00Z")
  const fake = () => {
    const rows: any[] = []
    const service = {
      listCatalogHealthSnapshots: jest.fn(async (f: any) => rows.filter((r) => r.week_key === f.week_key)),
      createCatalogHealthSnapshots: jest.fn(async (d: any) => { rows.push(d) }),
    }
    const logger = { info: jest.fn(), error: jest.fn() }
    const container: any = { resolve: (k: string) => (k === "catalogHealth" ? service : k === "logger" ? logger : null) }
    return { rows, service, logger, container }
  }
  beforeEach(() => (loadHealthProducts as jest.Mock).mockResolvedValue([product()]))

  it("stores the week once; a second call and a second process change nothing", async () => {
    const f = fake()
    expect(await recordWeeklySnapshot(f.container, MONDAY_NOON_LA)).toBe("recorded")
    expect(await recordWeeklySnapshot(f.container, MONDAY_NOON_LA)).toBe("exists")
    expect(f.rows).toHaveLength(1)
    expect(f.rows[0].week_key).toBe(weekKey(MONDAY_NOON_LA))
  })
  it("a lost race on the unique week is not an error", async () => {
    const f = fake()
    let calls = 0
    f.service.listCatalogHealthSnapshots.mockImplementation(async () => (calls++ === 0 ? [] : [{ id: "x" }]))
    f.service.createCatalogHealthSnapshots.mockRejectedValue(new Error("duplicate key"))
    expect(await recordWeeklySnapshot(f.container, MONDAY_NOON_LA)).toBe("exists")
  })
  it("the job acts only inside the Monday window and logs counts, never data", async () => {
    const f = fake()
    await weeklyJob(f.container, SATURDAY)
    expect(f.rows).toHaveLength(0)
    await weeklyJob(f.container, MONDAY_NOON_LA)
    expect(f.rows).toHaveLength(1)
    expect(f.logger.info).toHaveBeenCalledWith("[catalog-health] weekly snapshot recorded")
  })
  it("a failing read is logged and retried on the next wake-up (nothing stored)", async () => {
    const f = fake()
    ;(loadHealthProducts as jest.Mock).mockRejectedValueOnce(new Error("db down"))
    await weeklyJob(f.container, MONDAY_NOON_LA)
    expect(f.rows).toHaveLength(0)
    expect(f.logger.error).toHaveBeenCalledWith(expect.stringContaining("db down"))
    await weeklyJob(f.container, MONDAY_NOON_LA)
    expect(f.rows).toHaveLength(1)
  })
})
