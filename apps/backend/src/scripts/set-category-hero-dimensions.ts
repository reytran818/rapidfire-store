import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createHash } from "crypto"

// Records the real pixel size of one category's band picture in product_category.metadata.hero_image_dimensions
// ({ url, width, height }), the public category key the storefront reads (lib/util/hero-image-size.ts) to draw a
// wider picture at its own shape. The Medusa admin's metadata editor cannot edit an object value, so this is the
// data step that writes it (owner-decisions 82, a note: wide art withheld). Writes ONLY that key of ONE category.
//
// Width and height are never typed: they are read from the bytes of --file. WHO VOUCHES that --file is the picture
// --url serves: the operator, by giving --sha256, the SHA-256 of the picture the URL serves (for example from the
// rollout manifest or `shasum -a 256` of a fresh download); the bytes of --file must hash to it, so a wrong local file
// is refused (review round 3, finding 5). When the URL itself names the digest (the demo image store serves
// `<sha256>.webp`), --sha256 must also equal that name, so for those URLs the address vouches as well. The script
// never fetches the URL. The write is a compare-and-set on the category's CURRENT hero_image, which must equal --url
// exactly, so a size can never be recorded against another picture (the storefront also ignores a record whose url
// is not the hero in use). A record that already says the same is left alone (idempotent).
//
// medusa exec ./src/scripts/set-category-hero-dimensions.ts -- --category <id> --url <exact current hero_image>
//   --file <local copy of that picture> --sha256 <hex digest of the picture the url serves> --expect-database <name>
//   [--confirm]
// medusa exec ./src/scripts/set-category-hero-dimensions.ts -- --category <id> --url <exact current hero_image>
//   --remove --expect-database <name> [--confirm]
// Without --confirm nothing is written. Output is the category id and fixed outcome codes only.
// The storefront picks the change up by the category data cache lifetime, the revalidation route or a redeploy.

export const DIMENSIONS_KEY = "hero_image_dimensions"
const SCRIPT = "set-category-hero-dimensions.ts"
const MAX_SIDE = 10_000

export type DimensionsRecord = { url: string; width: number; height: number }
export type DimensionsOptions = {
  category: string
  url: string
  expectDatabase: string
  confirm: boolean
} & ({ mode: "set"; file: string; sha256: string } | { mode: "remove" })

export type DimensionsCategory = { id: string; deleted_at: string | Date | null; metadata: Record<string, unknown> | null }
export interface DimensionsTransaction {
  lock(id: string): Promise<DimensionsCategory | null>
  /** Compare-and-set on the current hero; a null record removes the key. Returns rows changed. */
  write(id: string, url: string, record: DimensionsRecord | null): Promise<number>
}
export interface DimensionsDatabase {
  currentDatabase(): Promise<string>
  transaction<T>(fn: (tx: DimensionsTransaction) => Promise<T>): Promise<T>
}
/** Reads the local file: its bytes (for the digest) and the size sharp reads from them. */
export type ReadSize = (file: string) => Promise<{ bytes: Uint8Array; width?: number; height?: number }>

const SHA256 = /^[0-9a-f]{64}$/

/** A digest the URL itself names (`.../<64 hex>.<ext>`, the demo image store's file names), else null. */
export function urlDigest(url: string): string | null {
  try {
    const name = new URL(url).pathname.split("/").pop() ?? ""
    const match = name.match(/^([0-9a-f]{64})\.[a-z0-9]+$/i)
    return match ? match[1].toLowerCase() : null
  } catch {
    return null
  }
}

export function parseDimensionsArgs(args: string[]): DimensionsOptions {
  const valued = ["--category", "--url", "--file", "--sha256", "--expect-database"]
  const values: Record<string, string | undefined> = {}
  const seen = new Set<string>()
  let confirm = false
  let remove = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (seen.has(arg)) throw new Error("argument_invalid")
    seen.add(arg)
    if (valued.includes(arg)) {
      const value = args[++i]
      values[arg] = value && !value.startsWith("--") ? value : undefined
    } else if (arg === "--confirm") confirm = true
    else if (arg === "--remove") remove = true
    else throw new Error("argument_invalid")
  }
  const category = values["--category"]
  const url = values["--url"]
  const expectDatabase = values["--expect-database"]
  if (!category || !/^pcat_[A-Za-z0-9]+$/.test(category)) throw new Error("category_invalid")
  if (!url || !/^https?:\/\/\S+$/i.test(url)) throw new Error("url_invalid")
  if (!expectDatabase) throw new Error("expect_database_missing")
  if (remove) {
    if (values["--file"] || values["--sha256"]) throw new Error("argument_invalid")
    return { mode: "remove", category, url, expectDatabase, confirm }
  }
  const file = values["--file"]
  if (!file) throw new Error("file_missing")
  const sha256 = values["--sha256"]?.toLowerCase()
  if (!sha256) throw new Error("sha256_missing")
  if (!SHA256.test(sha256)) throw new Error("sha256_invalid")
  const named = urlDigest(url)
  if (named && named !== sha256) throw new Error("sha256_url_mismatch")
  return { mode: "set", category, url, expectDatabase, confirm, file, sha256 }
}

/** The storefront's own rule (hero-image-size.ts): whole pixels up to 10,000, from 1:1 to 4:1. */
export function validSize(width: unknown, height: unknown): { width: number; height: number } | null {
  const side = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= MAX_SIDE ? v : null)
  const w = side(width)
  const h = side(height)
  if (!w || !h || w < h || w / h > 4) return null
  return { width: w, height: h }
}

export type DimensionsPlan = { outcome: "write" | "unchanged"; record: DimensionsRecord | null } | { outcome: "refused"; reason: string }

export function planDimensions(category: DimensionsCategory | null, options: DimensionsOptions, size: { width: number; height: number } | null): DimensionsPlan {
  if (!category || category.deleted_at) return { outcome: "refused", reason: "category_not_found" }
  const metadata = category.metadata ?? {}
  if (metadata.hero_image !== options.url) return { outcome: "refused", reason: "hero_url_mismatch" }
  const current = metadata[DIMENSIONS_KEY] as Partial<DimensionsRecord> | undefined
  if (options.mode === "remove") return current === undefined ? { outcome: "unchanged", record: null } : { outcome: "write", record: null }
  if (!size) return { outcome: "refused", reason: "size_invalid" }
  const record = { url: options.url, width: size.width, height: size.height }
  const same = !!current && typeof current === "object" && current.url === record.url && current.width === record.width
    && current.height === record.height && Object.keys(current).length === 3
  return same ? { outcome: "unchanged", record } : { outcome: "write", record }
}

export type DimensionsResult = { refused: string | null; outcome: "write" | "unchanged" | null; committed: boolean }

export async function runDimensions(db: DimensionsDatabase, options: DimensionsOptions, readSize: ReadSize, log: (line: string) => void): Promise<DimensionsResult> {
  const result: DimensionsResult = { refused: null, outcome: null, committed: false }
  const refuse = (reason: string) => {
    log(`refused: ${reason}, nothing was changed`)
    result.refused = reason
    return result
  }
  if ((await db.currentDatabase()) !== options.expectDatabase) return refuse("database_mismatch")
  let size: { width: number; height: number } | null = null
  if (options.mode === "set") {
    let read: Awaited<ReturnType<ReadSize>>
    try {
      read = await readSize(options.file)
    } catch {
      return refuse("file_unreadable")
    }
    if (createHash("sha256").update(read.bytes).digest("hex") !== options.sha256) return refuse("file_digest_mismatch")
    size = validSize(read.width, read.height)
    if (!size) return refuse("size_invalid")
  }
  let entered = false
  let written = false
  let plan: DimensionsPlan
  try {
    plan = await db.transaction(async (tx) => {
      entered = true
      const decided = planDimensions(await tx.lock(options.category), options, size)
      if (decided.outcome === "write" && options.confirm) {
        if ((await tx.write(options.category, options.url, decided.record)) !== 1) throw new Error("write_conflict")
        written = true
      }
      return decided
    })
  } catch (error) {
    if (written) throw new Error("commit_outcome_unknown")
    if (!entered) throw new Error("transaction_not_started")
    throw new Error((error as Error)?.message === "write_conflict" ? "write_conflict" : "write_failed")
  }
  if (plan.outcome === "refused") return refuse(plan.reason)
  result.outcome = plan.outcome
  result.committed = options.confirm && plan.outcome === "write"
  const verb = plan.outcome === "unchanged" ? "unchanged" : options.confirm ? options.mode : `would_${options.mode}`
  log(`category ${options.category}: ${verb}${size ? ` ${size.width}x${size.height}` : ""}`)
  return result
}

type Knex = {
  raw(sql: string, bindings?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number }>
  transaction<T>(fn: (trx: Knex & ((table: string) => any)) => Promise<T>): Promise<T>
}

export function knexDimensionsDatabase(knex: Knex): DimensionsDatabase {
  return {
    async currentDatabase() {
      return String((await knex.raw("select current_database() as name")).rows[0].name)
    },
    transaction(fn) {
      return knex.transaction(async (trx) => fn({
        async lock(id) {
          const rows = await trx("product_category").select("id", "deleted_at", "metadata").where("id", id).forUpdate()
          return (rows[0] as DimensionsCategory | undefined) ?? null
        },
        async write(id, url, record) {
          const sql = record
            ? `update product_category set metadata = metadata || jsonb_build_object(?::text, ?::jsonb)
                 where id = ? and deleted_at is null and metadata->>'hero_image' = ?`
            : `update product_category set metadata = metadata - ?::text
                 where id = ? and deleted_at is null and metadata->>'hero_image' = ?`
          const bindings = record ? [DIMENSIONS_KEY, JSON.stringify(record), id, url] : [DIMENSIONS_KEY, id, url]
          const done = (await trx.raw(sql, bindings)) as unknown as { rowCount?: number }
          return done.rowCount ?? 0
        },
      }))
    },
  }
}

/** Fixed text per failure: error text can quote SQL values, so it is never printed. */
export function dimensionsFailureMessage(error: unknown): string {
  const code = (error as Error)?.message
  if (code === "commit_outcome_unknown") return "commit_outcome_unknown: the write succeeded but the commit did not answer; check the category's metadata before running again"
  if (code === "write_conflict" || code === "write_failed") return `${code}: the transaction was rolled back, nothing was changed`
  if (code === "transaction_not_started") return "transaction_not_started: the transaction never started, nothing was changed"
  return "failed: nothing was changed"
}

/** `medusa exec` drops arguments after the script path; read them from argv like apply-category-heroes-demo-store.ts. */
export function dimensionsScriptArgs(args: string[], argv = process.argv): string[] {
  const execIndex = argv.indexOf("exec")
  if (execIndex >= 0 && argv[execIndex + 1]?.endsWith(SCRIPT)) return argv.slice(execIndex + 2).filter((arg) => arg !== "--")
  return args
}

export default async function setCategoryHeroDimensions({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  let options: DimensionsOptions
  try {
    options = parseDimensionsArgs(dimensionsScriptArgs(args ?? []))
  } catch (error) {
    logger.error(`${(error as Error).message}: nothing was changed`)
    process.exitCode = 1
    return
  }
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as Knex
  const readSize: ReadSize = async (file) => {
    const sharp = (await import("sharp")).default
    const bytes = await (await import("fs/promises")).readFile(file)
    const { width, height } = await sharp(bytes).metadata()
    return { bytes, width, height }
  }
  try {
    const result = await runDimensions(knexDimensionsDatabase(knex), options, readSize, (line) => logger.info(line))
    if (result.refused) process.exitCode = 1
  } catch (error) {
    logger.error(dimensionsFailureMessage(error))
    process.exitCode = 1
  }
}
