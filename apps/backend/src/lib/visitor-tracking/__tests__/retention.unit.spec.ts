import { addDays, daysBetween, laDay, laDayStart } from "../days"
import { planRetention, runRetention } from "../retention"
import { retentionDays } from "../config"

describe("visitor tracking: Los Angeles days", () => {
  it("names the Los Angeles day of an instant", () => {
    expect(laDay(new Date("2026-10-11T06:59:00Z"))).toBe("2026-10-10") // 23:59 PDT
    expect(laDay(new Date("2026-10-11T07:00:00Z"))).toBe("2026-10-11") // 00:00 PDT
    expect(laDay(new Date("2026-01-15T07:59:00Z"))).toBe("2026-01-14") // PST
    expect(laDay(new Date("2026-01-15T08:00:00Z"))).toBe("2026-01-15")
  })

  it("finds the start of a day across daylight saving", () => {
    expect(laDayStart("2026-10-11").toISOString()).toBe("2026-10-11T07:00:00.000Z")
    expect(laDayStart("2026-01-15").toISOString()).toBe("2026-01-15T08:00:00.000Z")
    expect(laDayStart("2026-11-01").toISOString()).toBe("2026-11-01T07:00:00.000Z") // fall back day starts in PDT
    expect(laDayStart("2026-11-02").toISOString()).toBe("2026-11-02T08:00:00.000Z")
    expect(laDayStart("2026-03-08").toISOString()).toBe("2026-03-08T08:00:00.000Z") // spring forward day starts in PST
  })

  it("adds days and lists ranges", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(daysBetween("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"])
  })
})

describe("visitor tracking: retention plan", () => {
  const now = new Date("2026-10-11T20:00:00Z") // 13:00 on 2026-10-11 in Los Angeles

  it("aggregates every day it is about to delete, plus yesterday, and never today", () => {
    const plan = planRetention({
      now,
      retentionDays: 90,
      eventDays: ["2026-06-01", "2026-07-10", "2026-07-12", "2026-10-09", "2026-10-10", "2026-10-11"],
    })
    // 90 days kept including today: the oldest kept day is 2026-07-14.
    expect(plan.aggregate).toEqual(["2026-06-01", "2026-07-10", "2026-07-12", "2026-10-10"])
    expect(plan.delete_before.toISOString()).toBe(laDayStart("2026-07-14").toISOString())
    expect(plan.aggregate).not.toContain("2026-10-11")
  })

  it("every day older than the cut-off is in the aggregate list before it is deleted", () => {
    const eventDays = ["2026-01-01", "2026-05-05", "2026-07-13", "2026-07-14", "2026-08-01"]
    const plan = planRetention({ now, retentionDays: 90, eventDays })
    const cutoffDay = laDay(plan.delete_before)
    for (const d of eventDays.filter((d) => d < cutoffDay)) {
      expect(plan.aggregate).toContain(d)
    }
    expect(plan.aggregate).not.toContain("2026-07-14")
  })

  it("respects a short retention window", () => {
    const plan = planRetention({ now, retentionDays: 7, eventDays: ["2026-10-03", "2026-10-04", "2026-10-05"] })
    expect(laDay(plan.delete_before)).toBe("2026-10-05")
    expect(plan.aggregate).toEqual(["2026-10-03", "2026-10-04", "2026-10-10"])
  })

  it("reads VISITOR_EVENT_RETENTION_DAYS with a default of 90 and sane limits", () => {
    expect(retentionDays({})).toBe(395)
    expect(retentionDays({ VISITOR_EVENT_RETENTION_DAYS: "30" })).toBe(30)
    expect(retentionDays({ VISITOR_EVENT_RETENTION_DAYS: "abc" })).toBe(395)
    expect(retentionDays({ VISITOR_EVENT_RETENTION_DAYS: "-5" })).toBe(395)
    expect(retentionDays({ VISITOR_EVENT_RETENTION_DAYS: "1" })).toBe(7)
    expect(retentionDays({ VISITOR_EVENT_RETENTION_DAYS: "100000" })).toBe(730)
  })
})

describe("visitor tracking: retention run order", () => {
  it("writes the archive rows BEFORE it deletes any event", async () => {
    const calls: string[] = []
    const db = {
      raw: async (sql: string) => {
        const s = sql.replace(/\s+/g, " ").trim()
        if (s.startsWith("select distinct to_char")) {
          calls.push("list-days")
          return { rows: [{ day: "2026-01-01" }] }
        }
        if (s.startsWith("insert into visitor_daily_stat")) {
          calls.push("archive")
          return { rows: [] }
        }
        if (s.startsWith("delete from visitor_event")) {
          calls.push("delete-events")
          return { rows: [{ id: "a" }, { id: "b" }] }
        }
        if (s.startsWith("delete from visitor ")) {
          calls.push("delete-visitors")
          return { rows: [{ id: "v" }] }
        }
        // totals / funnel / breakdown reads
        calls.push("read")
        return { rows: [] }
      },
    }
    const result = await runRetention(db, { now: new Date("2026-10-11T20:00:00Z"), retentionDays: 90 })
    expect(result.deleted_events).toBe(2)
    expect(result.deleted_visitors).toBe(1)
    expect(result.aggregated).toEqual(["2026-01-01", "2026-10-10"])
    const firstDelete = calls.indexOf("delete-events")
    const lastArchive = calls.lastIndexOf("archive")
    expect(lastArchive).toBeGreaterThan(-1)
    expect(lastArchive).toBeLessThan(firstDelete)
    expect(calls.filter((c) => c === "archive")).toHaveLength(2)
  })

  it("deletes nothing when writing an archive row fails", async () => {
    const calls: string[] = []
    const db = {
      raw: async (sql: string) => {
        const s = sql.replace(/\s+/g, " ").trim()
        if (s.startsWith("select distinct to_char")) return { rows: [{ day: "2026-01-01" }] }
        if (s.startsWith("insert into visitor_daily_stat")) throw new Error("db down")
        if (s.startsWith("delete")) calls.push("delete")
        return { rows: [] }
      },
    }
    await expect(runRetention(db, { now: new Date("2026-10-11T20:00:00Z"), retentionDays: 90 })).rejects.toThrow("db down")
    expect(calls).toEqual([])
  })
})
