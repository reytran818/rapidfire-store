import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { demoImage } from "../lib/studio-photos/demo-image"

// Points the six category hero pictures of a catalog served by the demo image store (the hosted
// preview) at the demo store copies of their legacy originals: /demo-api/images/<sha>.webp, the
// same names the demo exporter gives them. Writes ONLY product_category.metadata.hero_image and
// the provenance key below, which every /store/* response strips (lib/studio-photo-public.ts).
//
// Nothing in the manifest is trusted. Each row is rebuilt from bytes before the catalog is read:
// the original's digest, its demo encoding (the demo name) and the demo file's bytes. Then, under
// row locks in one transaction, every manifest category must still exist with the same handle and
// carry exactly that legacy file as its hero (or this script's own provenance for it). Any problem
// refuses the whole run with nothing changed. Every write is a compare-and-set on the current hero.
//
// medusa exec ./src/scripts/apply-category-heroes-demo-store.ts -- --manifest <hero/manifest.json>
//   --originals <legacy uploads dir> --demo-files <hero dir> --demo-base-url https://<demo host>/demo-api/images/
//   --expect-database <name> [--confirm]
// medusa exec ./src/scripts/apply-category-heroes-demo-store.ts -- --revert --expect-database <name> [--confirm]
// Without --confirm nothing is written. Back up the target database first.
//
// The demo base is confirmed against the catalog itself: inside the transaction, every product
// thumbnail on a demo store path must already use exactly --demo-base-url (and at least one must),
// so a mistyped host is refused. The manifest must hold exactly HERO_ROW_COUNT rows.
//
// No event is emitted. Run from an operator machine, the event bus is this process's in-memory one:
// an event would reach no storefront queue, and could start this process's own search-index refresh
// against the target. The preview pages pick the change up by their cache lifetime, the storefront
// revalidation route or a redeploy (HERO-ROLLOUT.md, step 3).

export const HERO_PROVENANCE_KEY = "hero_image_demo_store"
/** The catalog has six top-level categories with a hero picture; a different count is a different job. */
export const HERO_ROW_COUNT = 6
export const NO_EVENTS_LINE = "no events emitted: this process's event bus reaches no storefront; the pages update by their cache lifetime, the revalidation route or a redeploy"
const SCRIPT = "apply-category-heroes-demo-store.ts"
const digestPattern = /^[a-f0-9]{64}$/
const demoNamePattern = /^[a-f0-9]{64}\.webp$/
const legacyNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/

export type HeroRow = { category_id: string; handle: string; legacy_file: string; source_sha256: string; demo_file: string }
export type HeroCategory = { id: string; handle: string; deleted_at: string | Date | null; metadata: Record<string, unknown> | null }
export type HeroProvenance = { version: 1; previous: string; applied: string; legacy_file: string; source_sha256: string; demo_file: string }
export type HeroWrite = { id: string; expected: string; hero: string; provenance: HeroProvenance | null }
export type HeroOptions =
  | { mode: "apply"; confirm: boolean; expectDatabase: string; manifest: string; originals: string; demoFiles: string; base: string }
  | { mode: "revert"; confirm: boolean; expectDatabase: string }

export interface HeroTransaction {
  /** Locks and returns the given categories, or (null) every category carrying the provenance key, deleted ones included. */
  lock(ids: string[] | null): Promise<HeroCategory[]>
  /** Distinct bases ("<origin><path>/demo-api/images/") of live product thumbnails on a demo store path. */
  demoStoreBases(): Promise<string[]>
  /** Compare-and-set on the current hero; a null provenance removes the key. Returns rows changed. */
  write(id: string, expected: string, hero: string, provenance: HeroProvenance | null): Promise<number>
}
export interface HeroDatabase {
  currentDatabase(): Promise<string>
  /** sha256 of "id=hero" lines of the categories considered, comparable with HERO-ROLLOUT.md's psql query. */
  fingerprint(ids: string[] | null): Promise<string>
  transaction<T>(fn: (tx: HeroTransaction) => Promise<T>): Promise<T>
}

export function parseHeroArgs(args: string[]): HeroOptions {
  const values: Record<string, string | undefined> = {}
  const valued = ["--manifest", "--originals", "--demo-files", "--demo-base-url", "--expect-database"]
  let confirm = false
  let revert = false
  const seen = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    // A flag given twice is refused: the last value must never silently win (--expect-database above all).
    if (seen.has(arg)) throw new Error("argument_invalid")
    seen.add(arg)
    if (valued.includes(arg)) {
      const value = args[++i]
      values[arg] = value && !value.startsWith("--") ? value : undefined
    } else if (arg === "--confirm") confirm = true
    else if (arg === "--revert") revert = true
    else throw new Error("argument_invalid")
  }
  const expectDatabase = values["--expect-database"]
  if (!expectDatabase) throw new Error("expect_database_required")
  if (revert) {
    if (["--manifest", "--originals", "--demo-files", "--demo-base-url"].some((flag) => flag in values)) throw new Error("revert_takes_no_manifest")
    return { mode: "revert", confirm, expectDatabase }
  }
  for (const flag of ["--manifest", "--originals", "--demo-files"]) {
    if (!values[flag]) throw new Error(`${flag.slice(2).replace("-", "_")}_required`)
  }
  const base = values["--demo-base-url"]
  let url: URL | null = null
  try {
    url = base ? new URL(base) : null
  } catch {}
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    !url.pathname.endsWith("/demo-api/images/") || url.href !== base) throw new Error("demo_base_url_invalid")
  return { mode: "apply", confirm, expectDatabase, manifest: values["--manifest"]!, originals: values["--originals"]!, demoFiles: values["--demo-files"]!, base: url.href }
}

/** Medusa's argument parser consumes unknown flags; recover only this script's raw tail. */
export function heroScriptArgs(args: string[], argv = process.argv): string[] {
  const execIndex = argv.indexOf("exec")
  if (execIndex >= 0 && argv[execIndex + 1]?.endsWith(SCRIPT)) return argv.slice(execIndex + 2).filter((arg) => arg !== "--")
  return args
}

const pgArray = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const isText = (value: unknown, max = 300): value is string => typeof value === "string" && value.length > 0 && value.length <= max

async function readOptional(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file)
  } catch {
    return null
  }
}

/** Rebuilds every manifest row from bytes. Problems carry the 1-based row and a reason only. */
export async function verifyHeroManifest(manifest: string, originals: string, demoFiles: string): Promise<{ rows: HeroRow[]; problems: { row: number; reason: string }[] }> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(manifest, "utf8"))
  } catch {
    return { rows: [], problems: [{ row: 0, reason: "manifest_invalid" }] }
  }
  const body = parsed as { version?: unknown; recipe?: unknown; rows?: unknown }
  if (!body || body.version !== 1 || body.recipe !== "demo-image" || !Array.isArray(body.rows)) {
    return { rows: [], problems: [{ row: 0, reason: "manifest_invalid" }] }
  }
  if (body.rows.length !== HERO_ROW_COUNT) return { rows: [], problems: [{ row: 0, reason: "manifest_row_count" }] }
  const problems: { row: number; reason: string }[] = []
  const rows: HeroRow[] = []
  const seen = { category_id: new Set<string>(), handle: new Set<string>(), legacy_file: new Set<string>(), demo_file: new Set<string>() }
  for (const [index, raw] of (body.rows as unknown[]).entries()) {
    const line = index + 1
    const r = raw as Record<string, unknown>
    if (!r || !isText(r.category_id, 100) || !isText(r.handle, 200) || !isText(r.legacy_file) || !legacyNamePattern.test(r.legacy_file) ||
      !isText(r.source_sha256) || !digestPattern.test(r.source_sha256) || !isText(r.demo_file) || !demoNamePattern.test(r.demo_file) ||
      Object.keys(r).length !== 5) {
      problems.push({ row: line, reason: "row_invalid" })
      continue
    }
    const row: HeroRow = { category_id: r.category_id, handle: r.handle, legacy_file: r.legacy_file, source_sha256: r.source_sha256, demo_file: r.demo_file }
    let duplicate = false
    for (const key of ["category_id", "handle", "legacy_file", "demo_file"] as const) {
      if (seen[key].has(row[key])) {
        problems.push({ row: line, reason: key === "category_id" ? "duplicate_category" : `duplicate_${key}` })
        duplicate = true
      }
      seen[key].add(row[key])
    }
    if (duplicate) continue
    const original = await readOptional(path.join(originals, row.legacy_file))
    if (!original) {
      problems.push({ row: line, reason: "original_missing" })
      continue
    }
    if (sha(original) !== row.source_sha256) {
      problems.push({ row: line, reason: "source_digest_mismatch" })
      continue
    }
    let encoded: Awaited<ReturnType<typeof demoImage>>
    try {
      encoded = await demoImage(original)
    } catch {
      problems.push({ row: line, reason: "original_unreadable" })
      continue
    }
    if (encoded.name !== row.demo_file) {
      problems.push({ row: line, reason: "demo_encoding_mismatch" })
      continue
    }
    const shipped = await readOptional(path.join(demoFiles, row.demo_file))
    if (!shipped) {
      problems.push({ row: line, reason: "demo_file_missing" })
      continue
    }
    if (!shipped.equals(encoded.data)) {
      problems.push({ row: line, reason: "demo_file_mismatch" })
      continue
    }
    rows.push(row)
  }
  return { rows, problems }
}

/** The file name of a plain absolute http(s) address (no query, fragment or encoding), else null. */
export function legacyFileOf(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.search || url.hash || value.includes("#") || value.includes("?") || url.username || url.password) return null
  const name = url.pathname.split("/").pop() ?? ""
  return legacyNamePattern.test(name) ? name : null
}

function readProvenance(value: unknown): HeroProvenance | null {
  const p = value as Record<string, unknown> | null
  if (!p || typeof p !== "object" || p.version !== 1 || !isText(p.previous, 2000) || !isText(p.applied, 2000) ||
    !isText(p.legacy_file) || !isText(p.source_sha256) || !isText(p.demo_file)) return null
  return { version: 1, previous: p.previous, applied: p.applied, legacy_file: p.legacy_file, source_sha256: p.source_sha256, demo_file: p.demo_file }
}

type Plan = { writes: HeroWrite[]; unchanged: number; problems: { category_id: string; reason: string }[]; skipped: { category_id: string; reason: string }[] }

/** null when the catalog's demo store thumbnails all use exactly this base (and some exist). */
export function demoBaseProblem(catalogBases: string[], base: string): string | null {
  if (catalogBases.length === 0) return "demo_host_unconfirmed"
  return catalogBases.every((b) => b === base) ? null : "demo_base_url_mismatch"
}

export function planHeroApply(rows: HeroRow[], categories: HeroCategory[], base: string): Plan {
  const plan: Plan = { writes: [], unchanged: 0, problems: [], skipped: [] }
  const byId = new Map(categories.map((c) => [c.id, c]))
  for (const row of rows) {
    const refuse = (reason: string) => plan.problems.push({ category_id: row.category_id, reason })
    const category = byId.get(row.category_id)
    if (!category || category.deleted_at) {
      refuse("category_missing")
      continue
    }
    if (category.handle !== row.handle) {
      refuse("handle_mismatch")
      continue
    }
    const hero = category.metadata?.hero_image
    const target = base + row.demo_file
    if (category.metadata && HERO_PROVENANCE_KEY in category.metadata) {
      const p = readProvenance(category.metadata[HERO_PROVENANCE_KEY])
      if (p && hero === target && p.applied === target && p.demo_file === row.demo_file && p.source_sha256 === row.source_sha256 &&
        p.legacy_file === row.legacy_file && legacyFileOf(p.previous) === row.legacy_file) plan.unchanged++
      else refuse("provenance_mismatch")
      continue
    }
    if (typeof hero !== "string" || !hero) {
      refuse("hero_missing")
      continue
    }
    if (hero === target) {
      refuse("hero_untracked")
      continue
    }
    if (legacyFileOf(hero) !== row.legacy_file) {
      refuse("hero_file_mismatch")
      continue
    }
    plan.writes.push({ id: category.id, expected: hero, hero: target, provenance: { version: 1, previous: hero, applied: target, legacy_file: row.legacy_file, source_sha256: row.source_sha256, demo_file: row.demo_file } })
  }
  return plan
}

export function planHeroRevert(categories: HeroCategory[]): Plan {
  const plan: Plan = { writes: [], unchanged: 0, problems: [], skipped: [] }
  for (const category of categories) {
    if (!category.metadata || !(HERO_PROVENANCE_KEY in category.metadata)) continue
    // A soft-deleted category is not shown anywhere and its row is not writable (deleted_at is null in
    // every write). It is reported and left as it is; a later revert picks it up if staff restore it.
    if (category.deleted_at) {
      plan.skipped.push({ category_id: category.id, reason: "category_deleted" })
      continue
    }
    const p = readProvenance(category.metadata[HERO_PROVENANCE_KEY])
    if (!p) plan.problems.push({ category_id: category.id, reason: "provenance_invalid" })
    else if (category.metadata.hero_image !== p.applied) plan.problems.push({ category_id: category.id, reason: "hero_changed_since_apply" })
    else plan.writes.push({ id: category.id, expected: p.applied, hero: p.previous, provenance: null })
  }
  return plan
}

export type HeroResult = { refused: string | null; planned: number; unchanged: number; written: number; changed: string[]; skipped: string[]; committed: boolean }

/** Logs ids, counts and reasons only: never an address, a digest of a secret or a connection string. */
export async function runHeroSwitch(db: HeroDatabase, options: HeroOptions, log: (line: string) => void): Promise<HeroResult> {
  const result: HeroResult = { refused: null, planned: 0, unchanged: 0, written: 0, changed: [], skipped: [], committed: false }
  const refuse = (reason: string) => {
    log(`${reason}: nothing was changed`)
    return { ...result, refused: reason }
  }
  let name: string
  try {
    name = await db.currentDatabase()
  } catch {
    return refuse("database_identity_unreadable")
  }
  if (name !== options.expectDatabase) return refuse("database_mismatch")
  log(`database ${name}`)
  let rows: HeroRow[] = []
  let ids: string[] | null = null
  if (options.mode === "apply") {
    const verified = await verifyHeroManifest(options.manifest, options.originals, options.demoFiles)
    for (const problem of verified.problems) log(`manifest row ${problem.row}: ${problem.reason}`)
    if (verified.problems.length) return refuse("manifest_refused")
    rows = verified.rows
    ids = rows.map((r) => r.category_id)
    log(`manifest verified from bytes: ${rows.length} rows`)
  }
  // Read before any transaction is opened: a failure here is a refusal, never a rollback.
  let before: string
  try {
    before = await db.fingerprint(ids)
  } catch {
    return refuse("fingerprint_unreadable")
  }
  log(`heroes before ${before}`)
  // Set once every write of a confirmed run succeeded and the callback returned: from then on a
  // failure of the transaction is a failure of COMMIT, whose outcome cannot be known from here.
  let writesDone = false
  // Set as soon as the callback runs, i.e. once BEGIN has succeeded: before that there is nothing to roll back.
  let entered = false
  let outcome: { refused: string | null; plan: Plan }
  try {
    outcome = await db.transaction(async (tx) => {
      entered = true
      if (options.mode === "apply") {
        const problem = demoBaseProblem(await tx.demoStoreBases(), options.base)
        if (problem) return { refused: problem, plan: { writes: [], unchanged: 0, problems: [], skipped: [] } }
      }
      const categories = await tx.lock(ids)
      const plan = options.mode === "apply" ? planHeroApply(rows, categories, options.base) : planHeroRevert(categories)
      for (const problem of plan.problems) log(`category ${problem.category_id}: ${problem.reason}`)
      if (plan.problems.length) return { refused: "catalog_refused", plan }
      if (options.confirm) {
        for (const write of plan.writes) {
          // A lost compare-and-set throws, which rolls back every write of this run.
          if ((await tx.write(write.id, write.expected, write.hero, write.provenance)) !== 1) throw new Error("write_conflict")
        }
        writesDone = plan.writes.length > 0
      }
      return { refused: null, plan }
    })
  } catch (error) {
    if (writesDone) throw new Error("commit_outcome_unknown")
    if (!entered) throw new Error("transaction_not_started")
    throw new Error((error as Error)?.message === "write_conflict" ? "write_conflict" : "write_failed")
  }
  result.planned = outcome.plan.writes.length
  result.unchanged = outcome.plan.unchanged
  if (outcome.refused) return refuse(outcome.refused)
  result.skipped = outcome.plan.skipped.map((s) => s.category_id)
  for (const skip of outcome.plan.skipped) log(`category ${skip.category_id}: ${skip.reason}, skipped`)
  if (options.confirm) {
    result.committed = true
    result.written = outcome.plan.writes.length
    result.changed = outcome.plan.writes.map((w) => w.id)
    try {
      log(`heroes after ${await db.fingerprint(ids)}`)
    } catch {
      // The transaction has committed: this is a read failure, never a rollback.
      log("heroes after unreadable: the writes were committed")
    }
  }
  const verb = options.mode === "apply" ? "apply" : "revert"
  log(`${options.confirm ? verb : `would_${verb}`} ${result.planned}, unchanged ${result.unchanged}${result.changed.length ? `: ${result.changed.join(", ")}` : ""}`)
  return result
}

type Knex = {
  raw(sql: string, bindings?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
  transaction<T>(fn: (trx: Knex & ((table: string) => any)) => Promise<T>): Promise<T>
}

// Thumbnails only: the hosted preview's product thumbnails are demo store URLs (apply-studio-photos-demo-store.ts).
const DEMO_BASES_SQL = `select distinct regexp_replace(thumbnail, '[a-f0-9]{64}[.]webp$', '') as base from product
  where deleted_at is null and thumbnail ~ '^https://[^/?#]+(/[^?#]*)?/demo-api/images/[a-f0-9]{64}[.]webp$' order by 1`

const FINGERPRINT_SQL = `select coalesce(encode(sha256(convert_to(string_agg(id || '=' || coalesce(metadata->>'hero_image', ''), E'\\n' order by id), 'UTF8')), 'hex'), 'none') as fp
  from product_category where deleted_at is null and (?::text[] is null or id = any(?::text[]))`

export function knexHeroDatabase(knex: Knex): HeroDatabase {
  return {
    async currentDatabase() {
      return String((await knex.raw("select current_database() as name")).rows[0].name)
    },
    async fingerprint(ids) {
      const list = ids ? pgArray(ids) : null
      return String((await knex.raw(FINGERPRINT_SQL, [list, list])).rows[0].fp)
    },
    transaction(fn) {
      return knex.transaction(async (trx) => fn({
        async lock(ids) {
          const query = trx("product_category").select("id", "handle", "deleted_at", "metadata").forUpdate()
          return ids ? query.whereIn("id", ids) : query.whereRaw("jsonb_exists(metadata, ?)", [HERO_PROVENANCE_KEY])
        },
        async demoStoreBases() {
          return (await trx.raw(DEMO_BASES_SQL)).rows.map((r) => String(r.base))
        },
        async write(id, expected, hero, provenance) {
          const sql = provenance
            ? `update product_category set metadata = jsonb_set(metadata, '{hero_image}', to_jsonb(?::text)) || jsonb_build_object(?::text, ?::jsonb)
                 where id = ? and deleted_at is null and metadata->>'hero_image' = ? and not jsonb_exists(metadata, ?)`
            : `update product_category set metadata = jsonb_set(metadata, '{hero_image}', to_jsonb(?::text)) - ?::text
                 where id = ? and deleted_at is null and metadata->>'hero_image' = ? and jsonb_exists(metadata, ?)`
          const bindings = provenance
            ? [hero, HERO_PROVENANCE_KEY, JSON.stringify(provenance), id, expected, HERO_PROVENANCE_KEY]
            : [hero, HERO_PROVENANCE_KEY, id, expected, HERO_PROVENANCE_KEY]
          const done = (await trx.raw(sql, bindings)) as unknown as { rowCount?: number }
          return done.rowCount ?? 0
        },
      }))
    },
  }
}

/** Fixed text per failure: error text can quote SQL values, so it is never printed. */
export function failureMessage(error: unknown): string {
  const code = (error as Error)?.message
  if (code === "commit_outcome_unknown") {
    return "commit_outcome_unknown: every write succeeded but the commit did not answer; the writes may or may not be saved. Compare the heroes fingerprint (HERO-ROLLOUT.md) before doing anything else"
  }
  if (code === "write_conflict" || code === "write_failed") return `${code}: the transaction was rolled back, nothing was changed`
  if (code === "transaction_not_started") return "transaction_not_started: the transaction never started, nothing was changed"
  // Every other error is raised outside the transaction, before any write (the after-commit read is caught above).
  return "failed: nothing was changed"
}

export default async function applyCategoryHeroesDemoStore({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  let options: HeroOptions
  try {
    options = parseHeroArgs(heroScriptArgs(args))
  } catch (error) {
    logger.error(`${(error as Error).message}: nothing was changed`)
    process.exitCode = 1
    return
  }
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as Knex
  let result: HeroResult
  try {
    result = await runHeroSwitch(knexHeroDatabase(knex), options, (line) => logger.info(line))
  } catch (error) {
    logger.error(failureMessage(error))
    process.exitCode = 1
    return
  }
  if (result.refused) {
    process.exitCode = 1
    return
  }
  if (result.changed.length) logger.info(NO_EVENTS_LINE)
}
