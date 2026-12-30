// The admin menu as data: five sections, their pages, who may open them, and the pure rules the Today page and the
// page finder use. No React and no fetch here, so every rule is unit tested. The server still decides access; this
// only decides what is shown (hidden is a convenience).

export type SectionId = "orders" | "catalog" | "marketing" | "insights" | "team"

export type Section = { id: SectionId; label: string; blurb: string }

export const SECTIONS: readonly Section[] = [
  { id: "orders", label: "Orders", blurb: "Payments, packing and delivery" },
  { id: "catalog", label: "Catalog", blurb: "Products, lab results and stock" },
  { id: "marketing", label: "Marketing", blurb: "Deals, rewards, reviews and email" },
  { id: "insights", label: "Insights", blurb: "Sales, visitors and downloads" },
  { id: "team", label: "Team", blurb: "Staff and who did what" },
]

export type PageDef = {
  id: string
  label: string
  /** Path inside the admin (react-router, no /app prefix). Never change one: bookmarks. */
  path: string
  section: SectionId
  description: string
  /** The permission the page's read route needs (lib/staff/route-policy.ts). */
  permission: string
  keywords: string[]
}

export const PAGES: readonly PageDef[] = [
  { id: "cashapp", label: "Cash App payments", path: "/cashapp-payments", section: "orders", description: "Match payments and mark orders paid", permission: "payments.view", keywords: ["unpaid", "mark paid", "payment", "cashtag"] },
  { id: "packing", label: "Packing list", path: "/packing-list", section: "orders", description: "Print what to pick for paid orders", permission: "orders.fulfil", keywords: ["pack", "pick", "print", "ship"] },
  { id: "order-tools", label: "Order tools", path: "/order-tools", section: "orders", description: "Fulfil, ship, add tracking and notes in bulk", permission: "customers.view", keywords: ["fulfil", "tracking", "notes", "flags", "bulk"] },
  { id: "deliveries", label: "Deliveries", path: "/deliveries", section: "orders", description: "Orders by delivery window", permission: "deliveries.view", keywords: ["window", "out for delivery", "driver"] },
  { id: "shipping-accounts", label: "Shipping accounts", path: "/shipping-accounts", section: "orders", description: "Which carrier account each customer ships on", permission: "customers.view", keywords: ["carrier", "ups", "fedex", "usps", "mixed", "account"] },
  { id: "delivery-settings", label: "Delivery settings", path: "/delivery", section: "orders", description: "Areas, hours and window sizes", permission: "admin.write", keywords: ["zip", "hours", "capacity"] },
  { id: "data-requests", label: "Data requests", path: "/data-requests", section: "orders", description: "Customer privacy requests", permission: "customers.export", keywords: ["privacy", "delete", "export", "cpra"] },
  { id: "lab", label: "Lab data", path: "/lab-data", section: "catalog", description: "Potency, terpenes and certificates", permission: "catalog.view", keywords: ["thc", "cbd", "coa", "potency", "terpenes"] },
  { id: "listing", label: "Listing assistant", path: "/listing-assistant", section: "catalog", description: "New products from photos", permission: "listing.read", keywords: ["photos", "new product", "draft"] },
  { id: "low-stock", label: "Low stock", path: "/low-stock", section: "catalog", description: "What is out or running low", permission: "catalog.view", keywords: ["out of stock", "alert", "threshold"] },
  { id: "restock", label: "Restock by file", path: "/restock", section: "catalog", description: "Add, set or remove stock from a spreadsheet", permission: "inventory.history", keywords: ["receive", "csv", "inventory", "upload"] },
  { id: "stock-history", label: "Stock history", path: "/inventory-ledger", section: "catalog", description: "Every stock change, who and why", permission: "inventory.history", keywords: ["ledger", "movements", "inventory"] },
  { id: "buying", label: "Buying", path: "/buying", section: "catalog", description: "What to order, when and how much", permission: "buying.view", keywords: ["forecast", "reorder", "supplier", "brief"] },
  { id: "deals", label: "Deals & fees", path: "/deals-fees", section: "marketing", description: "Bundles, shipping offers and payment pricing", permission: "marketing.view", keywords: ["discount", "promotion", "bundle", "fee"] },
  { id: "rewards", label: "Rewards", path: "/rewards", section: "marketing", description: "Cash back and store credit", permission: "marketing.view", keywords: ["loyalty", "credit", "points"] },
  { id: "affiliates", label: "Affiliates", path: "/affiliates", section: "marketing", description: "Referral partners, commissions and payouts", permission: "affiliates.view", keywords: ["referral", "commission", "payout"] },
  { id: "reviews", label: "Reviews", path: "/reviews", section: "marketing", description: "Approve customer reviews and testimonials", permission: "reviews.moderate", keywords: ["testimonial", "moderate", "ratings"] },
  { id: "email-campaigns", label: "Email campaigns", path: "/email-campaigns", section: "marketing", description: "Consented campaign sending and results", permission: "marketing.stats", keywords: ["campaign", "email", "results"] },
  { id: "abandoned", label: "Abandoned carts", path: "/abandoned-carts", section: "marketing", description: "Reminder emails for unfinished bags", permission: "marketing.stats", keywords: ["reminder", "recover"] },
  { id: "emails", label: "Emails sent", path: "/email-log", section: "marketing", description: "Every email, and which failed", permission: "customers.view", keywords: ["email log", "failed", "retry", "notifications"] },
  { id: "dashboard", label: "Dashboard", path: "/dashboard", section: "insights", description: "Sales, orders and top products", permission: "reports.view", keywords: ["revenue", "top products", "overview"] },
  { id: "sales", label: "Sales report", path: "/sales-report", section: "insights", description: "Sales for any date range, with a download", permission: "reports.view", keywords: ["revenue", "csv", "refunds", "report"] },
  { id: "visitors", label: "Visitors", path: "/visitors", section: "insights", description: "Visits, conversion, visitor and order heatmaps", permission: "visitors.view", keywords: ["traffic", "funnel", "analytics", "heatmap", "location", "events", "campaigns"] },
  { id: "deadlines", label: "Deadlines", path: "/compliance-dates", section: "insights", description: "Sales tax filing and licence dates", permission: "reports.view", keywords: ["tax", "licence", "license", "renewal", "filing", "due"] },
  { id: "exports", label: "Exports", path: "/exports", section: "insights", description: "Download customers and orders", permission: "reports.view", keywords: ["csv", "download", "customers"] },
  { id: "staff", label: "Staff", path: "/staff", section: "team", description: "Who can do what, and staff invites", permission: "staff.invite", keywords: ["roles", "accounts", "access", "invite"] },
  { id: "activity", label: "Activity", path: "/activity", section: "team", description: "Who changed what, and when", permission: "audit.view", keywords: ["audit", "log", "history"] },
  { id: "shop-settings", label: "Shop settings", path: "/shop-settings", section: "team", description: "Business details, alerts, email wording, order timing and the customer dashboard", permission: "settings.edit", keywords: ["settings", "configure", "contact", "footer", "alerts", "email", "hours", "licence", "photos"] },
]

/** Actions people search for by what they want to do. Each opens the page that does it. */
export type ActionDef = { id: string; label: string; pageId: string; permission: string; keywords: string[] }

export const ACTIONS: readonly ActionDef[] = [
  { id: "mark-paid", label: "Mark a Cash App order paid", pageId: "cashapp", permission: "payments.mark_paid", keywords: ["match payment", "confirm payment"] },
  { id: "print-packing", label: "Print a packing list", pageId: "packing", permission: "orders.fulfil", keywords: ["pick list"] },
  { id: "add-tracking", label: "Add tracking to an order", pageId: "order-tools", permission: "orders.fulfil", keywords: ["ship", "carrier"] },
  { id: "receive-stock", label: "Receive stock", pageId: "restock", permission: "inventory.edit", keywords: ["add stock", "delivery in"] },
  { id: "remove-stock", label: "Remove stock", pageId: "restock", permission: "inventory.edit", keywords: ["damaged", "count correction"] },
  { id: "enter-lab", label: "Enter lab results", pageId: "lab", permission: "lab.edit", keywords: ["certificate", "coa"] },
  { id: "new-product", label: "Add a product from photos", pageId: "listing", permission: "listing.use", keywords: ["create product"] },
  { id: "approve-review", label: "Approve a review", pageId: "reviews", permission: "reviews.moderate", keywords: ["moderate"] },
  { id: "retry-email", label: "Retry a failed email", pageId: "emails", permission: "admin.write", keywords: ["resend"] },
  { id: "download-sales", label: "Download a sales report", pageId: "sales", permission: "reports.view", keywords: ["csv"] },
  { id: "assign-role", label: "Change a staff role", pageId: "staff", permission: "staff.invite", keywords: ["access"] },
  { id: "invite-staff", label: "Invite a staff member", pageId: "staff", permission: "staff.invite", keywords: ["invite", "new staff", "account"] },
]

/** null means "not known yet": show everything rather than flash an empty menu. */
export type Permissions = readonly string[] | null | undefined

export const allowed = (permissions: Permissions, permission: string) => !permissions || permissions.includes(permission)

/** Who gets a live Today number: only roles that can act on it (a count nobody can act on is noise). */
export const TILE_PERMISSIONS = { cashApp: "payments.mark_paid", pack: "orders.fulfil", stock: "inventory.edit", emails: "admin.write", sales: "reports.view", deadlines: "reports.view" } as const

/** Live numbers are fetched only once the role is known: never "show everything while loading" for a request. */
export const mayFetch = (permissions: Permissions, permission: string) => !!permissions && permissions.includes(permission)

export const pageById = (id: string) => PAGES.find((p) => p.id === id)

export const pagesFor = (permissions: Permissions): PageDef[] => PAGES.filter((p) => allowed(permissions, p.permission))

export type SectionGroup = Section & { pages: PageDef[] }

/** Sections in menu order, each with only the pages this person may open. Empty sections are dropped. */
export const groupedPages = (permissions: Permissions): SectionGroup[] =>
  SECTIONS.map((s) => ({ ...s, pages: pagesFor(permissions).filter((p) => p.section === s.id) })).filter((s) => s.pages.length > 0)

export type FinderEntry = { key: string; label: string; hint: string; path: string; kind: "page" | "action" }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()

function score(query: string, label: string, keywords: string[]): number {
  const q = norm(query)
  if (!q) return 1
  const l = norm(label)
  if (l === q) return 100
  if (l.startsWith(q)) return 80
  if (l.split(" ").some((w) => w.startsWith(q))) return 60
  if (q.split(" ").every((w) => l.includes(w))) return 50
  if (keywords.some((k) => norm(k).includes(q))) return 30
  return 0
}

/** Pages and actions the person may use, best match first. An empty query lists the pages in menu order. */
export function findEntries(query: string, permissions: Permissions, limit = 8): FinderEntry[] {
  const out: Array<FinderEntry & { s: number }> = []
  for (const p of pagesFor(permissions)) {
    const s = score(query, p.label, p.keywords)
    if (s > 0) out.push({ key: `page:${p.id}`, label: p.label, hint: SECTIONS.find((x) => x.id === p.section)!.label, path: p.path, kind: "page", s })
  }
  if (norm(query)) {
    for (const a of ACTIONS) {
      const page = pageById(a.pageId)
      if (!page || !allowed(permissions, a.permission) || !allowed(permissions, page.permission)) continue
      const s = score(query, a.label, a.keywords)
      if (s > 0) out.push({ key: `action:${a.id}`, label: a.label, hint: page.label, path: page.path, kind: "action", s: s - 1 })
    }
  }
  return out.sort((a, b) => b.s - a.s).slice(0, limit).map(({ s: _s, ...rest }) => rest)
}

// ---- Today -----------------------------------------------------------------------------------------------------

export type Tone = "red" | "amber" | "neutral"

export const HOURS_RED_CASHAPP = 24
export const HOURS_RED_PACK = 24

export const ageLabel = (hours: number | null | undefined): string => {
  if (hours == null || !Number.isFinite(hours) || hours < 0) return ""
  if (hours < 1) return "under 1 hour"
  if (hours < 48) return `${Math.floor(hours)} hour${Math.floor(hours) === 1 ? "" : "s"}`
  return `${Math.floor(hours / 24)} days`
}

export const cashAppTone = (count: number, oldestHours: number | null): Tone =>
  count <= 0 ? "neutral" : oldestHours != null && oldestHours >= HOURS_RED_CASHAPP ? "red" : "amber"

export const packTone = (count: number, oldestHours: number | null): Tone =>
  count <= 0 ? "neutral" : oldestHours != null && oldestHours >= HOURS_RED_PACK ? "red" : "amber"

export const stockTone = (out: number, low: number): Tone => (out > 0 ? "red" : low > 0 ? "amber" : "neutral")

export const emailTone = (failed: number): Tone => (failed > 0 ? "amber" : "neutral")

export const deadlineTone = (overdue: number, dueSoon: number): Tone => (overdue > 0 ? "red" : dueSoon > 0 ? "amber" : "neutral")

export type NextUpRow = { key: string; title: string; detail: string; action: string; path: string; tone: Tone }

export type NextUpInput = {
  cashApp?: { count: number; atLeast?: boolean; rows: Array<{ number: string; amount: string; ageHours: number | null }> } | null
  pack?: { count: number; rows: Array<{ number: string; units: number; ageHours: number | null }> } | null
  stock?: { out: number; low: number } | null
  failedEmails?: number | null
  deadlines?: { rows: Array<{ title: string; dueDate: string; daysUntil: number }> } | null
}

export const NEXT_UP_LIMIT = 8

/** One row per thing a person must do, most urgent first: unpaid money, then orders to pack, then stock, then email. */
export function buildNextUp(input: NextUpInput, limit = NEXT_UP_LIMIT): { rows: NextUpRow[]; total: number; approximate: boolean } {
  const all: NextUpRow[] = []
  const oldestFirst = <T extends { ageHours: number | null }>(rows: T[]) => [...rows].sort((a, b) => (b.ageHours ?? -1) - (a.ageHours ?? -1))
  for (const r of oldestFirst(input.cashApp?.rows ?? [])) {
    all.push({
      key: `cashapp:${r.number}`,
      title: `Order ${r.number} is waiting for payment`,
      detail: [r.amount, r.ageHours != null ? `waiting ${ageLabel(r.ageHours)}` : ""].filter(Boolean).join(" · "),
      action: "Match payment",
      path: "/cashapp-payments",
      tone: cashAppTone(1, r.ageHours),
    })
  }
  for (const r of oldestFirst(input.pack?.rows ?? [])) {
    all.push({
      key: `pack:${r.number}`,
      title: `Order ${r.number} is paid and ready to pack`,
      detail: `${r.units} unit${r.units === 1 ? "" : "s"}${r.ageHours != null ? ` · paid ${ageLabel(r.ageHours)} ago` : ""}`,
      action: "Print packing list",
      path: "/packing-list",
      tone: packTone(1, r.ageHours),
    })
  }
  if (input.stock && input.stock.out > 0) {
    all.push({ key: "stock:out", title: `${input.stock.out} product${input.stock.out === 1 ? " is" : "s are"} out of stock`, detail: "Customers cannot buy them", action: "Restock", path: "/low-stock", tone: "red" })
  }
  if (input.stock && input.stock.low > 0) {
    all.push({ key: "stock:low", title: `${input.stock.low} product${input.stock.low === 1 ? " is" : "s are"} running low`, detail: "At or below the alert level", action: "See low stock", path: "/low-stock", tone: "amber" })
  }
  if (input.failedEmails && input.failedEmails > 0) {
    all.push({ key: "email:failed", title: `${input.failedEmails} email${input.failedEmails === 1 ? "" : "s"} failed to send`, detail: "A customer may be waiting for it", action: "Review emails", path: "/email-log", tone: "amber" })
  }
  for (const d of input.deadlines?.rows ?? []) {
    const late = d.daysUntil < 0
    all.push({
      key: `deadline:${d.title}:${d.dueDate}`,
      title: `${d.title} ${late ? "is overdue" : "is coming up"}`,
      detail: `${d.dueDate} · ${late ? `${-d.daysUntil} day${d.daysUntil === -1 ? "" : "s"} late` : d.daysUntil === 0 ? "due today" : `in ${d.daysUntil} day${d.daysUntil === 1 ? "" : "s"}`}`,
      action: "Open deadlines",
      path: "/compliance-dates",
      tone: late ? "red" : "amber",
    })
  }
  // Counts can exceed the rows we loaded: the page shows "See all" when total > rows.
  // Stock and email rows are always counted; an order source adds only the part of its count we did not load.
  const extra = (src?: { count: number; rows: unknown[] } | null) => (src ? Math.max(0, src.count - src.rows.length) : 0)
  const total = all.length + extra(input.cashApp) + extra(input.pack)
  return { rows: all.slice(0, limit), total, approximate: !!input.cashApp?.atLeast }
}

/** What the Next up list shows. An empty list is an all-clear ONLY when every source loaded. */
export const nextUpView = (rowCount: number, loading: boolean, anyError: boolean): "loading" | "incomplete" | "clear" | "rows" =>
  rowCount > 0 ? "rows" : loading ? "loading" : anyError ? "incomplete" : "clear"

/** "Saturday, October 17" in Los Angeles, whatever the staff computer's time zone. */
export const todayLabel = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric" }).format(now)

// ---- Most common jobs per role (the click test) -------------------------------------------------------------------

export type Job = { role: string; job: string; pageId: string }

/** The three jobs each role does most. From Today each is one click: a tile, a Next up row or a page card. */
export const COMMON_JOBS: readonly Job[] = [
  { role: "owner", job: "Match an unpaid Cash App order", pageId: "cashapp" },
  { role: "owner", job: "Check yesterday's sales", pageId: "sales" },
  { role: "owner", job: "Change a staff role", pageId: "staff" },
  { role: "manager", job: "Restock from a delivery", pageId: "restock" },
  { role: "manager", job: "Enter lab results", pageId: "lab" },
  { role: "manager", job: "See what to buy", pageId: "buying" },
  { role: "fulfilment", job: "Print the packing list", pageId: "packing" },
  { role: "fulfilment", job: "Ship an order with tracking", pageId: "order-tools" },
  { role: "fulfilment", job: "See today's deliveries", pageId: "deliveries" },
  { role: "support", job: "Look up an order", pageId: "order-tools" },
  { role: "support", job: "Approve a review", pageId: "reviews" },
  { role: "support", job: "Check a failed email", pageId: "emails" },
  { role: "accountant", job: "Download a sales report", pageId: "sales" },
  { role: "accountant", job: "Review the activity log", pageId: "activity" },
  { role: "accountant", job: "Open the dashboard", pageId: "dashboard" },
]

/** Clicks from Today: 1 when the page is on Today (tile, row or page card), else null. */
export const clicksFromToday = (pageId: string, permissions: Permissions): number | null =>
  pagesFor(permissions).some((p) => p.id === pageId) ? 1 : null
