// Admin-side client for /admin/visitors (plain fetch, session cookie auth).
// Types mirror src/lib/visitor-tracking (the admin bundle does not import backend code).

export type VisitorRow = {
  id: string
  first_seen_at: string
  last_seen_at: string
  session_count: number
  event_count: number
  device_type: string | null
  browser: string | null
  os: string | null
  country: string | null
  region: string | null
  city: string | null
  customer_id: string | null
  linked_at: string | null
  first_utm_source: string | null
  first_utm_campaign: string | null
  first_referrer: string | null
  last_utm_source: string | null
  last_utm_campaign: string | null
  last_referrer: string | null
}

export type VisitorDetail = {
  visitor: VisitorRow & {
    fingerprint_id: string | null
    first_utm_medium: string | null
    first_utm_term: string | null
    first_utm_content: string | null
    first_landing_path: string | null
    last_utm_medium: string | null
    last_utm_term: string | null
    last_utm_content: string | null
    last_landing_path: string | null
  }
  same_device_visitors: number
  events: {
    id: string
    type: string
    path: string | null
    occurred_at: string
    session_id: string | null
    landing: boolean
    utm_source: string | null
    utm_campaign: string | null
    referrer_host: string | null
    product_id: string | null
    product_title: string | null
    order_id: string | null
    quantity: number | null
    value: number | null
    currency_code: string | null
    detail: string | null
  }[]
}

async function request<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: "include", headers: { Accept: "application/json" } })
  const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null
  if (!response.ok) throw new Error(body?.message ?? `Request failed (${response.status})`)
  return body as T
}

export type IpinfoHealth = {
  tracking_enabled: boolean
  configured: boolean
  groups: Record<"location" | "asn" | "company" | "carrier" | "privacy", "available" | "not_on_plan" | "unknown">
  last_success_at: string | null
  last_failure_at: string | null
  last_failure_kind: string | null
  lookups_this_minute: number
  lookups_last_24h: number
  limits: { perMinute: number; perDay: number }
  queue: { pending: number; done: number; fetching: number }
}

export const getIpinfoHealth = () => request<IpinfoHealth>(`/admin/visitors/stats/ipinfo`)

/** One plain line for staff: never the token, never an address. */
export function ipinfoLine(h: IpinfoHealth): string {
  if (!h.configured) return "IP lookups: off (IPINFO_TOKEN is not set). Addresses wait in the queue."
  const groups = Object.entries(h.groups)
  const on = groups.filter(([, v]) => v === "available").map(([k]) => k)
  const off = groups.filter(([, v]) => v === "not_on_plan").map(([k]) => k)
  const parts = [
    `IP lookups: on. Plan returns ${on.length ? on.join(", ") : "nothing confirmed yet"}${off.length ? `; not on plan: ${off.join(", ")}` : ""}.`,
    `${h.lookups_last_24h} of ${h.limits.perDay} lookups used in 24 h (${h.lookups_this_minute}/${h.limits.perMinute} this minute).`,
    `Queue: ${h.queue.pending} waiting, ${h.queue.done} done.`,
  ]
  if (h.last_failure_kind)
    parts.push(
      `Last failure: ${h.last_failure_kind.replace(/_/g, " ")}${h.last_failure_at ? ` at ${when(h.last_failure_at)}` : ""}.`
    )
  return parts.join(" ")
}

export const listVisitors = (p: { offset: number; limit: number; linked: boolean }) =>
  request<{ visitors: VisitorRow[]; count: number; limit: number; offset: number }>(
    `/admin/visitors?limit=${p.limit}&offset=${p.offset}${p.linked ? "&linked=1" : ""}`
  )

export const getVisitor = (id: string) => request<VisitorDetail>(`/admin/visitors/${encodeURIComponent(id)}`)

export const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`)
export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
export const money = (v: number) => v.toLocaleString(undefined, { style: "currency", currency: "USD" })
export const shortId = (id: string) => `${id.slice(0, 8)}…${id.slice(-4)}`

export const EVENT_LABELS: Record<string, string> = {
  page_view: "Page view",
  product_view: "Product view",
  search: "Search",
  add_to_cart: "Added to bag",
  begin_checkout: "Started checkout",
  purchase: "Purchase",
  login: "Signed in",
  signup: "Signed up",
}
