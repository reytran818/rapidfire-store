import { createHash } from "node:crypto"
import { isIP } from "node:net"
import { isPublicIp } from "../client-ip"
import { type Db, pgTextArray, queryRows } from "../search/db"
import { newId } from "./ingest-id"

// ipinfo enrichment with as few lookups as possible (owner amendment 2026-12-03, docs/analytics/schema.md).
//
//  1. Token: IPINFO_TOKEN is read from the backend env only and sent ONLY in the Authorization header. It is never
//     in a URL, a log line, an error, a database row or an API answer (`scrub` removes it from every message).
//  2. Deadline: one batch call has ONE total deadline (DNS to the last body byte, LOOKUP_DEADLINE_MS) and at most
//     one retry after RETRY_DELAY_MS, in the background job only. Ingestion never calls ipinfo.
//  3. Failure is harmless: timeout, 429, 5xx or bad JSON leave the address `pending` ("unenriched") and it is retried
//     later. A partial answer is kept and asked ONCE more after the cool-off, then waits for the 30-day refresh
//     (`saveDetails`). Nothing here can throw into ingestion or checkout.
//  4. Negative cache: a failed address is not asked again before next_attempt_at = now + 60 s x 2^(failures - 1),
//     capped at NEGATIVE_MAX_MS (6 h), so an outage cannot burn the quota.
//  5. In flight: a row claim (FOR UPDATE SKIP LOCKED, status `fetching`) keeps processes apart, and one shared run
//     plus a bounded in-memory key set keeps one process from asking for the same key twice.
//  6. IPv6 is grouped by /64 (`ipLookupKey`): the event keeps the full raw address, one lookup serves the /64.
//  7. Budget: a rolling cap of uncached lookups over the preceding 60 seconds and 24 hours (IPINFO_LOOKUPS_PER_MINUTE
//     / _PER_DAY), counted in per-second `ip_lookup_usage` buckets under an advisory lock. Budget is reserved BEFORE
//     every network attempt, the retry included, so every request sent is counted; when it is spent no request is
//     sent and the rows wait for the next window.
//  8. Plan detection: a field group the plan does not include is remembered per token (`ip_lookup_health`, keyed by
//     a short digest of the token, never the token) and no longer re-asked; the admin health line lists the groups.
//  9. Memory: every in-process structure is capped (MAX_IN_FLIGHT, MAX_RECENT); the database is the source of truth.
// 10. Every stored field is validated and length-limited (`parseIpinfo`): the answer is external input.
//
// Private, loopback, link-local, documentation, benchmark, multicast and reserved addresses never get a row.
//
// Erasure (Data requests): the cache rows of a subject's addresses that no kept visitor or event still carries are
// deleted with the subject's events (`purgeErasedIpInfo`). The enrichment run and that delete share the transaction
// advisory lock IPINFO_FETCH_LOCK: the run re-reads its claimed rows after taking it and sends only rows that still
// exist, and the delete waits for a call in flight. So no address is sent to ipinfo after its erasure committed.

export const REFRESH_AFTER_MS = 30 * 24 * 3_600_000
export const CLAIM_TTL_MS = 10 * 60_000
export const NEGATIVE_BASE_MS = 60_000
export const NEGATIVE_MAX_MS = 6 * 3_600_000
export const BATCH_SIZE = 100
export const IPINFO_BATCH_URL = "https://ipinfo.io/batch"
export const LOOKUP_DEADLINE_MS = 4_000
export const RETRY_DELAY_MS = 1_500
export const DEFAULT_LOOKUPS_PER_MINUTE = 300
export const DEFAULT_LOOKUPS_PER_DAY = 20_000
export const MAX_IN_FLIGHT = 1_000
export const MAX_RECENT = 5_000
export const RECENT_TTL_MS = 60_000
/** Answers needed before an always-present group is declared missing from the plan. */
export const PLAN_SAMPLE = 20
/** Advisory lock shared by an enrichment call and the erasure of cache rows (hashtext of this name). */
export const IPINFO_FETCH_LOCK = "rf-ipinfo-fetch"

const fetchLock = (db: Db) => db.raw(`select pg_advisory_xact_lock(hashtext(?))`, [IPINFO_FETCH_LOCK])

/** The cache keys a set of visitor or visitor_event rows carry (their stored ip_key, else derived from ip). */
export function ipKeysOfRows(rows: readonly Record<string, unknown>[] = []): string[] {
  const keys = new Set<string>()
  for (const row of rows) {
    if (typeof row.ip_key === "string" && row.ip_key) keys.add(row.ip_key)
    const derived = typeof row.ip === "string" ? ipLookupKey(row.ip) : null
    if (derived) keys.add(derived)
  }
  return [...keys].sort()
}

/**
 * Erasure: deletes the cache rows of `keys` that no visitor_event or visitor carries apart from the subject's own
 * (`erasing`). Run BEFORE the subject's events and visitors are deleted, inside the data-request writer boundary: if a
 * later step fails, those rows still exist, so the retry's fresh snapshot finds the keys again (the keys are never
 * held only in memory). A key another visitor or event still carries is shared and kept. Takes IPINFO_FETCH_LOCK first,
 * so it waits for an enrichment call in flight. New events for the subject's visitors are refused by their record
 * tombstones, which the erasure writes before this runs.
 */
export async function purgeErasedIpInfo(
  db: Db,
  keys: readonly string[],
  erasing: { visitorIds?: readonly string[]; eventIds?: readonly string[] } = {}
): Promise<number> {
  if (keys.length === 0) return 0
  const work = async (tx: Db) => {
    await fetchLock(tx)
    const rows = await queryRows(
      tx,
      `delete from ip_info i where i.ip_key = any(?::text[])
         and not exists (select 1 from visitor_event e where e.ip_key = i.ip_key and not (e.id = any(?::text[])))
         and not exists (select 1 from visitor v where v.ip_key = i.ip_key and not (v.id = any(?::text[])))
       returning id`,
      [pgTextArray([...keys]), pgTextArray([...(erasing.eventIds ?? [])]), pgTextArray([...(erasing.visitorIds ?? [])])]
    )
    return rows.length
  }
  return db.transaction ? db.transaction(work) : work(db)
}

// --- keys ---------------------------------------------------------------------------------------------------------

function expandV6(ip: string): number[] | null {
  let text = ip.toLowerCase()
  const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (tail) {
    const parts = tail[1].split(".").map(Number)
    text = text.slice(0, -tail[1].length) + `${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`
  }
  const halves = text.split("::")
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(":") : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  const groups = [...head, ...Array(Math.max(0, fill)).fill("0"), ...rest]
  if (groups.length !== 8) return null
  const out = groups.map((g) => Number.parseInt(g, 16))
  return out.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? out : null
}

/** True only for an address a real visitor can have: public, not reserved, not documentation, not a bogon. */
export function isLookupEligible(raw: string | null | undefined): boolean {
  if (!raw) return false
  const ip = raw.trim()
  if (!isIP(ip) || !isPublicIp(ip)) return false
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split(".").map(Number)
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false // IETF, TEST-NET-1
    if (a === 198 && b === 51 && c === 100) return false // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return false // TEST-NET-3
    if (a === 192 && b === 88 && c === 99) return false // 6to4 relay anycast
    if (a === 198 && (b === 18 || b === 19)) return false // benchmarking
    return true
  }
  const lower = ip.toLowerCase()
  if (lower.startsWith("::ffff:")) return isLookupEligible(lower.slice(7))
  const g = expandV6(lower)
  if (!g) return false
  // Only global unicast (2000::/3) is public; documentation, Teredo, 6to4 and ORCHID are skipped.
  if (g[0] < 0x2000 || g[0] > 0x3fff) return false
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false
  if (g[0] === 0x2001 && g[1] === 0) return false
  if (g[0] === 0x2002) return false
  if (g[0] === 0x2001 && g[1] >= 0x10 && g[1] <= 0x2f) return false
  if (g[0] === 0x3fff && g[1] <= 0x0fff) return false // 3fff::/20 documentation
  return true
}

/**
 * The cache and lookup key of an address: IPv4 as is, IPv6 as its /64 ("2606:4700:4700:0::/64"). Null for an
 * address that is never looked up. The event keeps the full raw address; one lookup serves the whole /64.
 */
export function ipLookupKey(raw: string | null | undefined): string | null {
  if (!isLookupEligible(raw)) return null
  const ip = raw!.trim().toLowerCase()
  if (isIP(ip) === 4) return ip
  if (ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4) return ip.slice(7)
  const g = expandV6(ip)!
  return `${g.slice(0, 4).map((n) => n.toString(16)).join(":")}::/64`
}

/** The address sent to ipinfo for a key: the IPv4 itself, or the /64's network address. */
export function lookupAddressOf(key: string): string {
  return key.endsWith("/64") ? key.slice(0, -3) : key
}

// --- bounded in-memory state (9) ---------------------------------------------------------------------------------

/** Keys this process is looking up right now. Capped: over the cap a claimed key is released, never stored. */
const inFlight = new Set<string>()
/** Keys enqueued in the last RECENT_TTL_MS: a repeat beacon skips the upsert. Insertion-ordered, capped. */
const recent = new Map<string, number>()

export function memoryStats() {
  return { in_flight: inFlight.size, recent: recent.size, max_in_flight: MAX_IN_FLIGHT, max_recent: MAX_RECENT }
}

export function resetIpInfoMemory() {
  inFlight.clear()
  recent.clear()
  running = null
}

function rememberRecent(key: string, now: number): boolean {
  const seen = recent.get(key)
  if (seen !== undefined && now - seen < RECENT_TTL_MS) return false
  recent.delete(key)
  recent.set(key, now)
  while (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value as string)
  return true
}

/** Records that an address was seen. Never calls ipinfo. At most one upsert per key per minute per process. */
export async function enqueueIpLookup(db: Db, ip: string | null | undefined, now: Date): Promise<boolean> {
  const key = ipLookupKey(ip)
  if (!key) return false
  if (!rememberRecent(key, now.getTime())) return true
  await db.raw(
    `insert into ip_info (id, ip_key, status, attempts, next_attempt_at, last_seen_at, created_at, updated_at)
     values (?, ?, 'pending', 0, ?, ?, now(), now())
     on conflict (ip_key) where deleted_at is null do update set last_seen_at = greatest(ip_info.last_seen_at, excluded.last_seen_at)`,
    [newId("ipi"), key, now, now]
  )
  return true
}

// --- budget (7) ----------------------------------------------------------------------------------------------------

export type LookupLimits = { perMinute: number; perDay: number }

export function lookupLimits(env: Record<string, string | undefined> = process.env): LookupLimits {
  const read = (name: string, fallback: number) => {
    const n = Number.parseInt((env[name] ?? "").trim(), 10)
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 1_000_000) : fallback
  }
  return { perMinute: read("IPINFO_LOOKUPS_PER_MINUTE", DEFAULT_LOOKUPS_PER_MINUTE), perDay: read("IPINFO_LOOKUPS_PER_DAY", DEFAULT_LOOKUPS_PER_DAY) }
}

// Usage is bucketed per second (the column keeps its name `minute`): a bucket counts while it starts within the
// last 60 seconds (or 24 hours) of the current second.
const secondOf = (now: Date) => Math.floor(now.getTime() / 1_000) * 1_000

/** Lookups charged in the preceding 60 seconds and the preceding 24 hours, both rolling. */
export async function usage(db: Db, now: Date): Promise<{ minute: number; day: number }> {
  const second = secondOf(now)
  const rows = await queryRows(
    db,
    `select coalesce(sum(lookups) filter (where minute > ?), 0)::int as minute_count, coalesce(sum(lookups), 0)::int as day_count
     from ip_lookup_usage where minute > ? and deleted_at is null`,
    [new Date(second - 60_000), new Date(second - 86_400_000)]
  )
  return { minute: Number(rows[0]?.minute_count ?? 0), day: Number(rows[0]?.day_count ?? 0) }
}

export function remainingBudget(used: { minute: number; day: number }, limits: LookupLimits): number {
  return Math.max(0, Math.min(limits.perMinute - used.minute, limits.perDay - used.day))
}

async function charge(db: Db, now: Date, count: number) {
  if (count <= 0) return
  const second = new Date(secondOf(now))
  await db.raw(
    `insert into ip_lookup_usage (id, minute, lookups, created_at, updated_at) values (?, ?, ?, now(), now())
     on conflict (id) do update set lookups = ip_lookup_usage.lookups + excluded.lookups, updated_at = now()`,
    [`ilu_${second.toISOString().slice(0, 19)}`, second, count]
  )
}

/**
 * Reserves `count` lookups for one more network attempt (the retry), all or nothing, under the same advisory lock as
 * the claim. False = the budget cannot cover the whole batch, so the attempt is not made.
 */
export async function reserveLookups(db: Db, now: Date, count: number, limits: LookupLimits): Promise<boolean> {
  if (count <= 0) return true
  const work = async (tx: Db) => {
    await tx.raw(`select pg_advisory_xact_lock(hashtext('rf-ipinfo-budget'))`).catch(() => undefined)
    if (remainingBudget(await usage(tx, now), limits) < count) return false
    await charge(tx, now, count)
    return true
  }
  return db.transaction ? db.transaction(work) : work(db)
}

/**
 * Claims up to `limit` due keys, marking them `fetching`. Due = pending past its cool-off, or done and seen again
 * after its lookup turned 30 days old, or a fetching claim older than CLAIM_TTL_MS (a crashed worker).
 */
export async function claimDue(db: Db, now: Date, limit = BATCH_SIZE): Promise<string[]> {
  if (limit <= 0) return []
  const rows = await queryRows(
    db,
    `update ip_info set status = 'fetching', claimed_at = ?, updated_at = now()
     where id in (
       select id from ip_info
       where deleted_at is null and (
         (status = 'pending' and (next_attempt_at is null or next_attempt_at <= ?))
         or (status = 'done' and fetched_at < ? and last_seen_at > fetched_at)
         or (status = 'fetching' and claimed_at < ?)
       )
       order by last_seen_at desc nulls last
       limit ?
       for update skip locked
     )
     returning ip_key`,
    [now, now, new Date(now.getTime() - REFRESH_AFTER_MS), new Date(now.getTime() - CLAIM_TTL_MS), limit]
  )
  return rows.map((r) => String(r.ip_key))
}

/** Claim within the rolling budget and charge it, in ONE transaction under an advisory lock when available. */
export async function claimWithinBudget(db: Db, now: Date, limits: LookupLimits, max = BATCH_SIZE): Promise<{ keys: string[]; spent: boolean }> {
  const work = async (tx: Db) => {
    await tx.raw(`select pg_advisory_xact_lock(hashtext('rf-ipinfo-budget'))`).catch(() => undefined)
    const left = remainingBudget(await usage(tx, now), limits)
    if (left <= 0) return { keys: [] as string[], spent: true }
    const keys = await claimDue(tx, now, Math.min(max, left))
    await charge(tx, now, keys.length)
    return { keys, spent: false }
  }
  return db.transaction ? db.transaction(work) : work(db)
}

// --- answer parsing (10) ---------------------------------------------------------------------------------------------

export const FIELD_GROUPS = ["location", "asn", "company", "carrier", "privacy"] as const
export type FieldGroup = (typeof FIELD_GROUPS)[number]
/** Groups every answer carries when the plan has them; carrier only exists for mobile networks. */
const ALWAYS_PRESENT: FieldGroup[] = ["asn", "company", "privacy"]

export type IpDetails = {
  city: string | null
  region: string | null
  country: string | null
  postal: string | null
  latitude: number | null
  longitude: number | null
  timezone: string | null
  asn: string | null
  as_name: string | null
  as_domain: string | null
  as_type: string | null
  company_name: string | null
  company_domain: string | null
  company_type: string | null
  carrier_name: string | null
  carrier_mcc: string | null
  carrier_mnc: string | null
  is_vpn: boolean | null
  is_proxy: boolean | null
  is_tor: boolean | null
  is_relay: boolean | null
  is_hosting: boolean | null
  privacy_service: string | null
  is_anycast: boolean | null
  is_mobile: boolean | null
}

type Loose = Record<string, unknown>
const isObj = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v)
const obj = (v: unknown): Loose => (isObj(v) ? v : {})
// Free text from the answer: control and bidi characters removed, whitespace folded, length capped.
const text = (v: unknown, max = 120): string | null => {
  if (typeof v !== "string") return null
  const clean = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim()
  return clean ? clean.slice(0, max) : null
}
const match = (v: unknown, re: RegExp, max: number): string | null => {
  const t = text(v, max + 1)
  return t && t.length <= max && re.test(t) ? t : null
}
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null)
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
const NET_TYPE = /^(isp|business|hosting|education|government|inactive)$/

/** A group the answer explicitly refuses (an error object or a string such as an upgrade notice). */
function refused(v: unknown): boolean {
  return typeof v === "string" || (isObj(v) && ("error" in v || "message" in v) && Object.keys(v).length <= 3)
}

export type ParsedAnswer = { details: IpDetails; present: FieldGroup[]; refused: FieldGroup[] }

/** One ipinfo answer (any plan) to validated columns. Abuse contact and hosted domains are dropped. */
export function parseIpinfo(raw: unknown, skip: readonly FieldGroup[] = []): ParsedAnswer | null {
  const r = obj(raw)
  if (r.bogon === true || typeof r.ip !== "string" || !isIP(r.ip.trim())) return null
  const present: FieldGroup[] = []
  const refusedGroups: FieldGroup[] = []
  const group = (name: FieldGroup, v: unknown): Loose => {
    if (refused(v)) {
      refusedGroups.push(name)
      return {}
    }
    if (!isObj(v) || skip.includes(name)) return {}
    present.push(name)
    return v
  }
  const [lat, lon] = typeof r.loc === "string" && /^-?\d{1,3}(\.\d+)?,-?\d{1,3}(\.\d+)?$/.test(r.loc) ? r.loc.split(",").map(Number) : [NaN, NaN]
  if (typeof r.country === "string" || typeof r.loc === "string") present.push("location")
  const asn = group("asn", r.asn)
  const company = group("company", r.company)
  const carrier = group("carrier", r.carrier)
  const privacy = group("privacy", r.privacy)
  const org = text(r.org, 200)
  const orgAsn = org?.match(/^AS\d{1,10}\b/)?.[0] ?? null
  return {
    present,
    refused: refusedGroups,
    details: {
      city: text(r.city, 80),
      region: text(r.region, 80),
      country: match(typeof r.country === "string" ? r.country.toUpperCase() : null, /^[A-Z]{2}$/, 2),
      postal: match(r.postal, /^[A-Za-z0-9][A-Za-z0-9 -]{0,11}$/, 12),
      latitude: Number.isFinite(lat) && Math.abs(lat) <= 90 ? lat : null,
      longitude: Number.isFinite(lon) && Math.abs(lon) <= 180 ? lon : null,
      timezone: match(r.timezone, /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/, 60),
      // The max plan gives an asn object; lighter plans give "AS15169 Google LLC" in org.
      asn: match(asn.asn, /^AS\d{1,10}$/, 12) ?? orgAsn,
      as_name: text(asn.name, 120) ?? (org && orgAsn ? text(org.slice(orgAsn.length), 120) : null),
      as_domain: match(asn.domain, DOMAIN, 253),
      as_type: match(asn.type, NET_TYPE, 12),
      company_name: text(company.name, 120),
      company_domain: match(company.domain, DOMAIN, 253),
      company_type: match(company.type, NET_TYPE, 12),
      carrier_name: text(carrier.name, 80),
      carrier_mcc: match(carrier.mcc, /^\d{3}$/, 3),
      carrier_mnc: match(carrier.mnc, /^\d{2,3}$/, 3),
      is_vpn: bool(privacy.vpn),
      is_proxy: bool(privacy.proxy),
      is_tor: bool(privacy.tor),
      is_relay: bool(privacy.relay),
      is_hosting: bool(privacy.hosting),
      privacy_service: text(privacy.service, 80),
      is_anycast: bool(r.is_anycast ?? r.anycast),
      is_mobile: Object.keys(carrier).length > 0 ? true : bool(r.is_mobile),
    },
  }
}

// --- plan detection (8) ------------------------------------------------------------------------------------------------

/** A short one-way digest of the token, so a new token resets plan knowledge. The token itself is never stored. */
export function tokenFingerprint(token: string): string {
  return createHash("sha256").update(`rf-ipinfo:${token.trim()}`).digest("hex").slice(0, 16)
}

export type GroupState = "available" | "not_on_plan" | "unknown"
export type PlanState = { fingerprint: string; answers: number; seen: Partial<Record<FieldGroup, number>>; refused: FieldGroup[] }

export function emptyPlan(fingerprint: string): PlanState {
  return { fingerprint, answers: 0, seen: {}, refused: [] }
}

/** What the answers so far say about each group. */
export function groupStates(plan: PlanState): Record<FieldGroup, GroupState> {
  const out = {} as Record<FieldGroup, GroupState>
  for (const g of FIELD_GROUPS) {
    if ((plan.seen[g] ?? 0) > 0) out[g] = "available"
    else if (plan.refused.includes(g)) out[g] = "not_on_plan"
    else if (ALWAYS_PRESENT.includes(g) && plan.answers >= PLAN_SAMPLE) out[g] = "not_on_plan"
    else out[g] = "unknown"
  }
  return out
}

export function notOnPlan(plan: PlanState): FieldGroup[] {
  const states = groupStates(plan)
  return FIELD_GROUPS.filter((g) => states[g] === "not_on_plan")
}

export function recordAnswer(plan: PlanState, answer: ParsedAnswer): PlanState {
  const seen = { ...plan.seen }
  for (const g of answer.present) seen[g] = (seen[g] ?? 0) + 1
  const refusedSet = new Set([...plan.refused, ...answer.refused.filter((g) => !(seen[g] ?? 0))])
  return { ...plan, answers: plan.answers + 1, seen, refused: [...refusedSet] }
}

/** Always-present groups the plan HAS (or may have) that this answer lacks: the key is asked once more later. */
export function missingGroups(plan: PlanState, answer: ParsedAnswer): FieldGroup[] {
  const off = notOnPlan(plan)
  return ALWAYS_PRESENT.filter((g) => !answer.present.includes(g) && !off.includes(g) && (plan.seen[g] ?? 0) > 0)
}

export type Health = {
  plan: PlanState
  last_success_at: string | null
  last_failure_at: string | null
  last_failure_kind: FailureKind | null
}

export async function loadHealth(db: Db, fingerprint: string): Promise<Health> {
  const rows = await queryRows(db, `select * from ip_lookup_health where id = 'default' and deleted_at is null`)
  const row = rows[0]
  const stored = row && isObj(row.plan) ? (row.plan as PlanState) : null
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
  if (!row || !stored || stored.fingerprint !== fingerprint || row.token_fingerprint !== fingerprint) {
    return { plan: emptyPlan(fingerprint), last_success_at: null, last_failure_at: null, last_failure_kind: null }
  }
  return {
    plan: { fingerprint, answers: Number(stored.answers) || 0, seen: obj(stored.seen) as PlanState["seen"], refused: (Array.isArray(stored.refused) ? stored.refused : []).filter((g: unknown): g is FieldGroup => FIELD_GROUPS.includes(g as FieldGroup)) },
    last_success_at: iso(row.last_success_at),
    last_failure_at: iso(row.last_failure_at),
    last_failure_kind: (row.last_failure_kind as FailureKind) ?? null,
  }
}

export async function saveHealth(db: Db, health: Health): Promise<void> {
  await db.raw(
    `insert into ip_lookup_health (id, token_fingerprint, plan, last_success_at, last_failure_at, last_failure_kind, created_at, updated_at)
     values ('default', ?, ?::jsonb, ?, ?, ?, now(), now())
     on conflict (id) do update set token_fingerprint = excluded.token_fingerprint, plan = excluded.plan,
       last_success_at = excluded.last_success_at, last_failure_at = excluded.last_failure_at,
       last_failure_kind = excluded.last_failure_kind, deleted_at = null, updated_at = now()`,
    [health.plan.fingerprint, JSON.stringify(health.plan), health.last_success_at, health.last_failure_at, health.last_failure_kind]
  )
}

// --- the call (1, 2, 3) ---------------------------------------------------------------------------------------------

export type FailureKind = "timeout" | "network" | "rate_limited" | "server" | "auth" | "bad_json" | "bad_answer"

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export class LookupError extends Error {
  constructor(readonly kind: FailureKind) {
    super(`ipinfo lookup failed: ${kind}`)
  }
}

const transient = (kind: FailureKind) => kind === "timeout" || kind === "network" || kind === "rate_limited" || kind === "server"

/** Removes the token (and its Bearer form) from any text. */
export function scrub(message: string, token: string | null | undefined): string {
  const t = token?.trim()
  return (t ? message.split(t).join("[token]") : message).slice(0, 200)
}

/** One batch call with ONE total deadline covering connect, headers and the whole body. */
export async function fetchBatch(addresses: string[], token: string, fetcher: Fetcher, deadlineMs = LOOKUP_DEADLINE_MS): Promise<Loose> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new LookupError("timeout"))
    }, deadlineMs)
    timer.unref?.()
  })
  const work = (async () => {
    let res: Awaited<ReturnType<Fetcher>>
    try {
      res = await fetcher(IPINFO_BATCH_URL, {
        method: "POST",
        // The token travels ONLY in this header.
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(addresses),
        signal: controller.signal,
      })
    } catch {
      throw new LookupError(controller.signal.aborted ? "timeout" : "network")
    }
    if (res.status === 429) throw new LookupError("rate_limited")
    if (res.status === 401 || res.status === 403) throw new LookupError("auth")
    if (!res.ok) throw new LookupError(res.status >= 500 ? "server" : "bad_answer")
    let body: unknown
    try {
      body = await res.json()
    } catch {
      throw new LookupError(controller.signal.aborted ? "timeout" : "bad_json")
    }
    if (!isObj(body)) throw new LookupError("bad_json")
    return body
  })()
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
    work.catch(() => undefined)
  }
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.())

/** At most one retry, after a pause, and only for a transient failure. */
export async function fetchWithRetry(
  addresses: string[],
  token: string,
  fetcher: Fetcher,
  opts: {
    deadlineMs?: number
    retryDelayMs?: number
    sleep?: (ms: number) => Promise<void>
    /** Reserves budget for the retry; false = no retry (the first failure stands). */
    beforeRetry?: () => Promise<boolean>
  } = {}
): Promise<Loose> {
  try {
    return await fetchBatch(addresses, token, fetcher, opts.deadlineMs)
  } catch (error) {
    const kind = error instanceof LookupError ? error.kind : "network"
    if (!transient(kind)) throw new LookupError(kind)
    await (opts.sleep ?? sleepFor)(opts.retryDelayMs ?? RETRY_DELAY_MS)
    if (opts.beforeRetry && !(await opts.beforeRetry())) throw new LookupError(kind)
    try {
      return await fetchBatch(addresses, token, fetcher, opts.deadlineMs)
    } catch (again) {
      throw new LookupError(again instanceof LookupError ? again.kind : "network")
    }
  }
}

// --- writes ------------------------------------------------------------------------------------------------------------

const DETAIL_COLUMNS: (keyof IpDetails)[] = [
  "city", "region", "country", "postal", "latitude", "longitude", "timezone", "asn", "as_name", "as_domain", "as_type",
  "company_name", "company_domain", "company_type", "carrier_name", "carrier_mcc", "carrier_mnc", "is_vpn", "is_proxy",
  "is_tor", "is_relay", "is_hosting", "privacy_service", "is_anycast", "is_mobile",
]

/**
 * Saves an answer. `partial` = an always-present group the plan has was missing. A FIRST partial answer is kept and
 * the key is asked ONCE more after the negative-cache cool-off (attempts counted, not reset). A second partial answer
 * in a row is kept as done: the key then waits for the normal 30-day refresh, so an address that never carries the
 * group is not asked again and again. A complete answer clears the partial state.
 */
export async function saveDetails(db: Db, key: string, parsed: ParsedAnswer, now: Date, partial: boolean): Promise<void> {
  // Every right-hand side reads the row as it was before this update (Postgres semantics).
  const retry = `(? and not ip_info.partial)`
  await db.raw(
    `update ip_info set ${DETAIL_COLUMNS.map((c) => `${c} = ?`).join(", ")}, groups = ?,
       status = case when ${retry} then 'pending' else 'done' end,
       next_attempt_at = case when ${retry}
         then ?::timestamptz + (interval '1 millisecond' * least(?, ? * power(2, least(ip_info.attempts, 20))))
         else null end,
       attempts = case when ? then ip_info.attempts + 1 else 0 end,
       partial = ?, fetched_at = ?, claimed_at = null, error = null, updated_at = now()
     where ip_key = ? and deleted_at is null`,
    [
      ...DETAIL_COLUMNS.map((c) => parsed.details[c]),
      parsed.present.join(",").slice(0, 60),
      partial,
      partial,
      now,
      NEGATIVE_MAX_MS,
      NEGATIVE_BASE_MS,
      partial,
      partial,
      now,
      key,
    ]
  )
}

/** A bogon or an address ipinfo cannot place: done, with nothing stored, so it is not asked again for 30 days. */
async function markEmpty(db: Db, keys: string[], now: Date) {
  if (keys.length === 0) return
  await db.raw(
    `update ip_info set status = 'done', fetched_at = ?, attempts = 0, next_attempt_at = null, claimed_at = null, error = 'no_data', updated_at = now()
     where ip_key = any(?::text[]) and deleted_at is null`,
    [now, pgTextArray(keys)]
  )
}

export function negativeTtlMs(failures: number): number {
  return Math.min(NEGATIVE_MAX_MS, NEGATIVE_BASE_MS * 2 ** Math.max(0, failures - 1))
}

/** Negative cache: back to pending, not asked again before 60 s x 2^(failures - 1), at most 6 h. Never permanent. */
export async function markFailed(db: Db, keys: string[], kind: FailureKind, now: Date): Promise<void> {
  if (keys.length === 0) return
  await db.raw(
    `update ip_info set
       attempts = attempts + 1,
       status = 'pending',
       next_attempt_at = ?::timestamptz + (interval '1 millisecond' * least(?, ? * power(2, least(attempts, 20)))),
       claimed_at = null, error = ?, updated_at = now()
     where ip_key = any(?::text[]) and deleted_at is null`,
    [now, NEGATIVE_MAX_MS, NEGATIVE_BASE_MS, kind, pgTextArray(keys)]
  )
}

// --- one run --------------------------------------------------------------------------------------------------------

export type EnrichResult = {
  claimed: number
  saved: number
  failed: number
  empty: number
  skipped: "no_token" | "budget" | null
  failure: FailureKind | null
}

export type EnrichOptions = {
  token: string | null | undefined
  fetcher: Fetcher
  now?: Date
  limits?: LookupLimits
  batchSize?: number
  deadlineMs?: number
  retryDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

let running: Promise<EnrichResult> | null = null

/**
 * One enrichment run: claim within budget, one batch call (one retry at most), save. Without a token nothing is
 * claimed (rows stay pending). Concurrent calls in one process share the run in flight. It never rejects: any
 * database or network trouble is reported as a failure and the addresses are retried later.
 */
export function runIpEnrichment(db: Db, opts: EnrichOptions): Promise<EnrichResult> {
  const token = opts.token?.trim()
  if (!token) return Promise.resolve({ claimed: 0, saved: 0, failed: 0, empty: 0, skipped: "no_token", failure: null })
  if (running) return running
  running = enrich(db, token, opts)
    .catch((): EnrichResult => ({ claimed: 0, saved: 0, failed: 0, empty: 0, skipped: null, failure: "network" }))
    .finally(() => {
      running = null
    })
  return running
}

async function enrich(db: Db, token: string, opts: EnrichOptions): Promise<EnrichResult> {
  const now = opts.now ?? new Date()
  const health = await loadHealth(db, tokenFingerprint(token))
  const claim = await claimWithinBudget(db, now, opts.limits ?? lookupLimits(), opts.batchSize ?? BATCH_SIZE)
  if (claim.keys.length === 0) return { claimed: 0, saved: 0, failed: 0, empty: 0, skipped: claim.spent ? "budget" : null, failure: null }
  // In-process de-duplication (the row claim already keeps processes apart).
  const keys: string[] = []
  const released: string[] = []
  for (const key of claim.keys) {
    if (inFlight.has(key) || inFlight.size >= MAX_IN_FLIGHT) released.push(key)
    else {
      inFlight.add(key)
      keys.push(key)
    }
  }
  if (released.length) {
    await db.raw(`update ip_info set status = 'pending', claimed_at = null, updated_at = now() where ip_key = any(?::text[]) and status = 'fetching'`, [pgTextArray(released)])
  }
  try {
    // The call and the saves run under IPINFO_FETCH_LOCK, after a fresh read of the claimed rows: a row an erasure
    // deleted after the claim is not sent.
    const run = (tx: Db) => lookUp(tx, db, keys, token, health, now, opts)
    return await (db.transaction ? db.transaction(run) : run(db))
  } finally {
    for (const key of keys) inFlight.delete(key)
  }
}

async function lookUp(db: Db, budgetDb: Db, claimed: string[], token: string, health: Health, now: Date, opts: EnrichOptions): Promise<EnrichResult> {
  await fetchLock(db)
  const live = new Set(
    (await queryRows(db, `select ip_key from ip_info where ip_key = any(?::text[]) and deleted_at is null`, [pgTextArray(claimed)])).map((r) => String(r.ip_key))
  )
  const keys = claimed.filter((k) => live.has(k))
  if (keys.length === 0) return { claimed: 0, saved: 0, failed: 0, empty: 0, skipped: null, failure: null }
  {
    const byAddress = new Map(keys.map((k) => [lookupAddressOf(k), k]))
    let answers: Loose
    try {
      const limits = opts.limits ?? lookupLimits()
      answers = await fetchWithRetry([...byAddress.keys()], token, opts.fetcher, {
        ...opts,
        // The first attempt was charged with the claim; the retry is charged before it is sent.
        beforeRetry: () => reserveLookups(budgetDb, opts.now ?? new Date(), byAddress.size, limits),
      })
    } catch (error) {
      const kind = error instanceof LookupError ? error.kind : "network"
      await markFailed(db, keys, kind, now)
      await saveHealth(db, { ...health, last_failure_at: now.toISOString(), last_failure_kind: kind })
      return { claimed: keys.length, saved: 0, failed: keys.length, empty: 0, skipped: null, failure: kind }
    }
    let plan = health.plan
    let saved = 0
    const empty: string[] = []
    const unanswered: string[] = []
    for (const [address, key] of byAddress) {
      if (!Object.prototype.hasOwnProperty.call(answers, address)) {
        unanswered.push(key)
        continue
      }
      const parsed = parseIpinfo(answers[address], notOnPlan(plan))
      if (!parsed) {
        empty.push(key)
        continue
      }
      plan = recordAnswer(plan, parsed)
      await saveDetails(db, key, parsed, now, missingGroups(plan, parsed).length > 0)
      saved++
    }
    await markEmpty(db, empty, now)
    await markFailed(db, unanswered, "bad_answer", now)
    await saveHealth(db, {
      plan,
      last_success_at: saved > 0 ? now.toISOString() : health.last_success_at,
      last_failure_at: unanswered.length ? now.toISOString() : health.last_failure_at,
      last_failure_kind: unanswered.length ? "bad_answer" : health.last_failure_kind,
    })
    return { claimed: keys.length, saved, failed: unanswered.length, empty: empty.length, skipped: null, failure: unanswered.length ? "bad_answer" : null }
  }
}

// --- admin health line ------------------------------------------------------------------------------------------------

export type HealthView = {
  configured: boolean
  groups: Record<FieldGroup, GroupState>
  last_success_at: string | null
  last_failure_at: string | null
  last_failure_kind: FailureKind | null
  lookups_this_minute: number
  lookups_last_24h: number
  limits: LookupLimits
  queue: { pending: number; done: number; fetching: number }
}

/** What staff see. Never the token or its digest, never an address. */
export async function healthView(db: Db, token: string | null | undefined, now: Date, limits: LookupLimits = lookupLimits()): Promise<HealthView> {
  const configured = !!token?.trim()
  const health = configured ? await loadHealth(db, tokenFingerprint(token!)) : null
  const used = await usage(db, now)
  const counts = await queryRows(db, `select status, count(*)::int as n from ip_info where deleted_at is null group by status`)
  const queue = { pending: 0, done: 0, fetching: 0 }
  for (const row of counts) if (row.status in queue) queue[row.status as keyof typeof queue] = Number(row.n)
  return {
    configured,
    groups: groupStates(health?.plan ?? emptyPlan("")),
    last_success_at: health?.last_success_at ?? null,
    last_failure_at: health?.last_failure_at ?? null,
    last_failure_kind: health?.last_failure_kind ?? null,
    lookups_this_minute: used.minute,
    lookups_last_24h: used.day,
    limits,
    queue,
  }
}
