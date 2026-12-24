import { readdirSync, readFileSync, existsSync } from "fs"
import { join } from "path"
import { ROLE_PERMISSIONS, PERMISSION_KEYS } from "../../../lib/staff/roles"
import { matchRoute } from "../../../lib/staff/route-policy"
import {
  ACTIONS, COMMON_JOBS, PAGES, SECTIONS, buildNextUp, cashAppTone, clicksFromToday, findEntries, groupedPages,
  nextUpView, packTone, pagesFor, TILE_PERMISSIONS, mayFetch, stockTone, todayLabel, ageLabel, allowed,
} from "../nav-model"

const ROUTES = join(__dirname, "..", "..", "routes")

describe("menu model", () => {
  it("shows Restock by file to catalog without cost permission", () => {
    expect(pagesFor(ROLE_PERMISSIONS.catalog).map((page) => page.id)).toContain("restock")
    expect(ROLE_PERMISSIONS.catalog).not.toContain("costs.view")
  })
  it("has five sections and every page belongs to one", () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(["Orders", "Catalog", "Marketing", "Insights", "Team"])
    for (const p of PAGES) expect(SECTIONS.some((s) => s.id === p.section)).toBe(true)
  })

  it("has unique ids, paths and labels", () => {
    for (const key of ["id", "path", "label"] as const) {
      const v = PAGES.map((p) => p[key])
      expect(new Set(v).size).toBe(v.length)
    }
  })

  it("points every page at a real route folder (old URLs keep working)", () => {
    const folders = readdirSync(ROUTES)
    for (const p of PAGES) {
      expect(folders).toContain(p.path.slice(1))
      expect(existsSync(join(ROUTES, p.path.slice(1), "page.tsx"))).toBe(true)
    }
  })

  it("uses only permissions that exist", () => {
    for (const p of PAGES) expect(PERMISSION_KEYS).toContain(p.permission)
    for (const a of ACTIONS) {
      expect(PERMISSION_KEYS).toContain(a.permission)
      expect(PAGES.some((p) => p.id === a.pageId)).toBe(true)
    }
  })

  it("groups by section in menu order and drops empty sections", () => {
    expect(groupedPages(null).map((g) => g.id)).toEqual(["orders", "catalog", "marketing", "insights", "team"])
    const fulfil = groupedPages(ROLE_PERMISSIONS.fulfilment).map((g) => g.id)
    expect(fulfil).not.toContain("team")
    expect(fulfil).not.toContain("insights")
  })

  it("shows everything while permissions are unknown", () => {
    expect(pagesFor(null)).toHaveLength(PAGES.length)
    expect(allowed(undefined, "staff.manage")).toBe(true)
  })

  it("hides pages a role cannot open", () => {
    const ids = (r: keyof typeof ROLE_PERMISSIONS) => pagesFor(ROLE_PERMISSIONS[r]).map((p) => p.id)
    expect(ids("fulfilment")).toContain("packing")
    expect(ids("fulfilment")).not.toContain("sales")
    expect(ids("fulfilment")).not.toContain("staff")
    expect(ids("support")).not.toContain("packing")
    expect(ids("accountant")).toContain("sales")
  })
})

describe("page permissions match the server's read policy", () => {
  it("every page's permission is what its main GET route requires", () => {
    const READ: Record<string, string> = {
      "cashapp": "/admin/cashapp/payments", "packing": "/admin/packing-list", "order-tools": "/admin/staff/orders",
      "deliveries": "/admin/deliveries", "delivery-settings": "/admin/delivery/settings", "data-requests": "/admin/data-requests",
      "lab": "/admin/lab-data/products", "listing": "/admin/listing-assistant/generations", "low-stock": "/admin/inventory-ops/low-stock",
      "restock": "/admin/inventory-ops/restock", "stock-history": "/admin/inventory-ops/movements", "buying": "/admin/forecasting",
      "deals": "/admin/deals-fees/settings", "rewards": "/admin/loyalty/settings", "affiliates": "/admin/affiliates",
      "reviews": "/admin/reviews", "abandoned": "/admin/abandoned-carts", "emails": "/admin/email/log",
      "dashboard": "/admin/reports/dashboard", "sales": "/admin/reports/sales", "visitors": "/admin/visitors/stats",
      "staff": "/admin/staff/roles", "activity": "/admin/staff/audit", "deadlines": "/admin/compliance-dates",
    }
    for (const [id, path] of Object.entries(READ)) {
      const page = PAGES.find((p) => p.id === id)!
      expect([id, matchRoute("GET", path).permission]).toEqual([id, page.permission])
    }
  })
})

describe("page finder", () => {
  it("finds a page by label start, word start and keyword", () => {
    expect(findEntries("pack", null)[0].label).toBe("Packing list")
    expect(findEntries("sales", null)[0].label).toBe("Sales report")
    expect(findEntries("terpenes", null)[0].label).toBe("Lab data")
  })
  it("finds actions and sends them to the page that does them", () => {
    const hit = findEntries("receive stock", null).find((e) => e.kind === "action")!
    expect(hit.path).toBe("/restock")
  })
  it("never offers what the role cannot open", () => {
    const labels = findEntries("staff", ROLE_PERMISSIONS.fulfilment).map((e) => e.label)
    expect(labels).not.toContain("Staff")
    expect(findEntries("mark a cash app", ROLE_PERMISSIONS.accountant).some((e) => e.kind === "action")).toBe(false)
  })
  it("lists pages in menu order for an empty query and respects the limit", () => {
    expect(findEntries("", null, 3)).toHaveLength(3)
    expect(findEntries("zzzz", null)).toEqual([])
  })
})

describe("Today tile access", () => {
  it("uses real permissions and gives a role only the numbers it can act on", () => {
    for (const p of Object.values(TILE_PERMISSIONS)) expect(PERMISSION_KEYS).toContain(p)
    const tiles = (r: keyof typeof ROLE_PERMISSIONS) => Object.entries(TILE_PERMISSIONS).filter(([, p]) => ROLE_PERMISSIONS[r].includes(p as never)).map(([k]) => k)
    expect(tiles("fulfilment")).toEqual(["pack"])
    expect(tiles("support")).toEqual([])
    expect(tiles("accountant")).toEqual(["sales", "deadlines"])
    expect(tiles("owner")).toHaveLength(6)
  })
  it("never fetches before the role is known", () => {
    expect(mayFetch(null, "orders.fulfil")).toBe(false)
    expect(mayFetch(["orders.fulfil"], "orders.fulfil")).toBe(true)
    expect(mayFetch(["admin.read"], "orders.fulfil")).toBe(false)
  })
})

describe("Today tones", () => {
  it("is calm with nothing to do, amber when due, red when old", () => {
    expect(cashAppTone(0, null)).toBe("neutral")
    expect(cashAppTone(2, 3)).toBe("amber")
    expect(cashAppTone(2, 30)).toBe("red")
    expect(packTone(1, 25)).toBe("red")
    expect(stockTone(0, 0)).toBe("neutral")
    expect(stockTone(0, 4)).toBe("amber")
    expect(stockTone(1, 4)).toBe("red")
  })
  it("words ages plainly", () => {
    expect(ageLabel(0.2)).toBe("under 1 hour")
    expect(ageLabel(1)).toBe("1 hour")
    expect(ageLabel(5.9)).toBe("5 hours")
    expect(ageLabel(72)).toBe("3 days")
    expect(ageLabel(null)).toBe("")
  })
  it("dates in Los Angeles whatever the clock", () => {
    expect(todayLabel(new Date("2026-10-17T05:00:00Z"))).toBe("Friday, October 16")
    expect(todayLabel(new Date("2026-10-17T20:00:00Z"))).toBe("Saturday, October 17")
  })
})

describe("Next up", () => {
  it("is empty when nothing needs a person", () => {
    expect(buildNextUp({ cashApp: { count: 0, rows: [] }, pack: { count: 0, rows: [] }, stock: { out: 0, low: 0 }, failedEmails: 0 })).toEqual({ rows: [], total: 0, approximate: false })
    expect(buildNextUp({}).rows).toEqual([])
  })
  it("orders money first, oldest first, and caps at 8", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ number: `#${i}`, amount: "$10.00", ageHours: i }))
    const out = buildNextUp({
      cashApp: { count: 6, rows },
      pack: { count: 4, rows: [{ number: "#9", units: 1, ageHours: 2 }, { number: "#8", units: 3, ageHours: 30 }, { number: "#7", units: 2, ageHours: 1 }, { number: "#6", units: 2, ageHours: 4 }] },
      stock: { out: 2, low: 1 },
      failedEmails: 3,
    })
    expect(out.rows).toHaveLength(8)
    expect(out.rows[0].key).toBe("cashapp:#5")
    expect(out.rows[0].action).toBe("Match payment")
    expect(out.rows[6].key).toBe("pack:#8")
    expect(out.rows[6].tone).toBe("red")
    expect(out.total).toBeGreaterThan(8)
  })
  it("uses singular and plural", () => {
    const one = buildNextUp({ stock: { out: 1, low: 0 }, failedEmails: 1 }).rows
    expect(one[0].title).toBe("1 product is out of stock")
    expect(one[1].title).toBe("1 email failed to send")
  })
})

describe("click test", () => {
  const roles = ["owner", "manager", "fulfilment", "support", "accountant"] as const
  it("gives every role exactly three common jobs", () => {
    for (const r of roles) expect(COMMON_JOBS.filter((j) => j.role === r)).toHaveLength(3)
  })
  it("puts every common job one click from Today for the role that does it", () => {
    for (const j of COMMON_JOBS) {
      expect([j.role, j.job, clicksFromToday(j.pageId, ROLE_PERMISSIONS[j.role as keyof typeof ROLE_PERMISSIONS])]).toEqual([j.role, j.job, 1])
    }
  })
})

describe("route configs", () => {
  const configOf = (folder: string) => readFileSync(join(ROUTES, folder, "page.tsx"), "utf8")
  const configBlock = (folder: string) => configOf(folder).split("export const config = defineRouteConfig(")[1] ?? ""
  it("keeps Insights and Team pages out of the sidebar (they live behind their landing page)", () => {
    for (const p of PAGES.filter((x) => x.section === "insights" || x.section === "team")) {
      expect(configBlock(p.path.slice(1))).not.toMatch(/label:/)
    }
  })
  it("nests Orders, Catalog and Marketing pages under Medusa's own sections", () => {
    const parent = { orders: "/orders", catalog: "/products", marketing: "/promotions" } as const
    for (const p of PAGES.filter((x) => x.section in parent)) {
      const src = configBlock(p.path.slice(1))
      expect([p.id, src.includes(`nested: "${parent[p.section as keyof typeof parent]}"`)]).toEqual([p.id, true])
    }
  })
})

describe("Next up total counts every source (review finding 4)", () => {
  it("adds stock and email rows to the unloaded part of an order count", () => {
    const rows = [{ number: "#1", amount: "$5.00", ageHours: 1 }]
    const out = buildNextUp({ cashApp: { count: 6, rows }, stock: { out: 1, low: 1 }, failedEmails: 2 })
    // 1 loaded order row + 2 stock + 1 email = 4 rows, plus 5 unloaded orders
    expect(out.total).toBe(9)
  })
  it("flags a lower bound when the Cash App list may be truncated", () => {
    expect(buildNextUp({ cashApp: { count: 200, atLeast: true, rows: [] } }).approximate).toBe(true)
    expect(buildNextUp({ cashApp: { count: 2, rows: [] } }).approximate).toBe(false)
  })
  it("words the pack row by payment age", () => {
    const out = buildNextUp({ pack: { count: 1, rows: [{ number: "#2", units: 2, ageHours: 5 }] } })
    expect(out.rows[0].detail).toContain("paid 5 hours ago")
  })
})

describe("nextUpView (review finding 2)", () => {
  it("never says clear while a source failed", () => {
    expect(nextUpView(0, false, true)).toBe("incomplete")
    expect(nextUpView(0, false, false)).toBe("clear")
    expect(nextUpView(0, true, true)).toBe("loading")
    expect(nextUpView(2, false, true)).toBe("rows")
  })
})

describe("Deadlines on Today", () => {
  it("lists overdue deadlines in red and due-soon ones in amber, after money and stock", () => {
    const out = buildNextUp({
      stock: { out: 1, low: 0 },
      deadlines: { rows: [{ title: "Quarterly return", dueDate: "2026-10-12", daysUntil: -6 }, { title: "Licence", dueDate: "2026-10-30", daysUntil: 12 }] },
    }).rows
    expect(out.map((r) => [r.key.split(":")[0], r.tone])).toEqual([["stock", "red"], ["deadline", "red"], ["deadline", "amber"]])
    expect(out[1].detail).toBe("2026-10-12 · 6 days late")
  })
  it("the tile follows the read permission, and a deadline is a plain read", () => {
    expect(TILE_PERMISSIONS.deadlines).toBe("reports.view")
    expect(matchRoute("GET", "/admin/compliance-dates").permission).toBe("reports.view")
    expect(matchRoute("POST", "/admin/compliance-dates").permission).toBe("admin.write")
    expect(matchRoute("POST", "/admin/compliance-dates/cmpd_1").permission).toBe("admin.write")
  })
})
