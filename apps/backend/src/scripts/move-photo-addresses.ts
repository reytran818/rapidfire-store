import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

// Gives every stored photo and file address its new beginning, after the files themselves were copied to the new place:
// at launch (from the development address to the photo storage) and whenever that storage gets another address.
//
// medusa exec ./src/scripts/move-photo-addresses.ts -- --from http://localhost:9100/static/ --to https://media.example.com/
// Counts what would change and writes nothing. Add --confirm --expect-database <name> to write; back up first.
//
// Use this and no SQL by hand. As soon as the address of an image or a thumbnail changes, the database drops its note of
// the original photo behind a cut-out (modules/studio-photo, Migration20261012082500), so going back to the originals
// would no longer work; and the storefront knows a cut-out only by the exact address noted in
// product.metadata.product_photo_dimensions. Here all places change in one transaction, and the notes are put back with
// the new addresses. A second run changes nothing. The shop's search and its recommendations hold copies that it renews
// itself; the copy of Medusa's own product search, for the search box of the staff pages, is renewed at the end.
// Rebuild the storefront afterwards, or wait a minute for its catalog cache.

const SCRIPT = "move-photo-addresses.ts"

type Place = { table: string; column: string; json?: true }

export const ADDRESS_PLACES: readonly Place[] = [
  { table: "image", column: "url" },
  { table: "product", column: "thumbnail" },
  { table: "product", column: "metadata", json: true },
  { table: "product_variant", column: "thumbnail" },
  { table: "product_category", column: "metadata", json: true },
  { table: "inventory_item", column: "thumbnail" },
  { table: "cart_line_item", column: "thumbnail" },
  { table: "order_line_item", column: "thumbnail" },
  { table: "order_claim_item_image", column: "url" },
  { table: "strain_profile", column: "coa_url" },
  { table: "coa_extraction", column: "file_url" },
  { table: "listing_generation", column: "images", json: true },
  { table: "studio_photo_state", column: "data", json: true },
]
/** The notes of the original photos: written last, from the copy taken before the first address changed. */
const NOTES = "studio_photo_state"
/** Copies of product addresses that the shop writes anew by itself. */
const RENEWED = ["smart_search_doc"]

export type MoveOptions = { from: string; to: string; confirm: boolean; expectDatabase?: string }
export type MoveResult = { refused?: string; moved: number; places: Record<string, number>; left: Record<string, number> }
type Rows = { rows: Record<string, unknown>[]; rowCount?: number | null }
export type AddressDatabase = {
  raw(sql: string, bindings?: readonly string[]): Promise<Rows>
  transaction<T>(fn: (trx: Pick<AddressDatabase, "raw">) => Promise<T>): Promise<T>
}

// A folder address: no characters that SQL patterns or JSON text would write differently.
const ADDRESS = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/(?:[A-Za-z0-9._~-]+\/)*$/
const LOCAL = /^http:\/\/(?:localhost|127\.0\.0\.1)[:/]/

export function parseMoveArgs(args: string[]): MoveOptions {
  const options: Partial<MoveOptions> & { confirm: boolean } = { confirm: false }
  for (let i = 0; i < args.length; i++) {
    const name = args[i]
    if (name === "--confirm") {
      options.confirm = true
      continue
    }
    const key = ({ "--from": "from", "--to": "to", "--expect-database": "expectDatabase" } as const)[name]
    const value = args[++i]
    if (!key || options[key] !== undefined || !value || value.startsWith("--")) throw new Error("argument_invalid")
    options[key] = value
  }
  const { from, to, confirm, expectDatabase } = options
  if (!from || !ADDRESS.test(from)) throw new Error("from_invalid: a folder address that ends with /")
  // Browsers block pictures without https on the shop's pages.
  if (!to || !ADDRESS.test(to) || (to.startsWith("http:") && !LOCAL.test(to))) throw new Error("to_invalid: an https folder address that ends with /")
  if (to.startsWith(from)) throw new Error("to_inside_from: a second run would move the addresses again")
  if (confirm && !expectDatabase) throw new Error("expect_database_missing")
  return { from, to, confirm, expectDatabase }
}

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`
const label = ({ table, column }: Place) => `${table}.${column}`
/** An address counts where it begins a value: the whole column, or a string inside JSON. */
const holds = ({ column, json }: Place) => json ? `position('"' || ?::text in ${quoted(column)}::text) > 0` : `starts_with(${quoted(column)}, ?::text)`

async function count(db: Pick<AddressDatabase, "raw">, place: Place, from: string): Promise<number> {
  const { rows } = await db.raw(`select count(*)::int as n from ${quoted(place.table)} where ${holds(place)}`, [from])
  return Number(rows[0].n)
}

/** Other columns whose name speaks of a picture, a file or a page text, and that still have the old address. They are named, never changed. */
async function leftOver(db: Pick<AddressDatabase, "raw">, from: string): Promise<Record<string, number>> {
  const known = new Set([...ADDRESS_PLACES.map(label)])
  const { rows } = await db.raw(`select c.table_name as "table", c.column_name as "column" from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = current_schema() and c.data_type in ('text', 'character varying', 'json', 'jsonb')
      and c.column_name ~ '(url|image|thumb|photo|picture|file|hero|logo|metadata|content)' order by 1, 2`)
  const left: Record<string, number> = {}
  for (const place of rows as Place[]) {
    if (known.has(label(place)) || RENEWED.includes(place.table)) continue
    const found = await db.raw(`select count(*)::int as n from ${quoted(place.table)} where position(?::text in ${quoted(place.column)}::text) > 0`, [from])
    if (Number(found.rows[0].n)) left[label(place)] = Number(found.rows[0].n)
  }
  return left
}

export async function movePhotoAddresses(db: AddressDatabase, options: MoveOptions): Promise<MoveResult> {
  const { from, to } = options
  if (options.expectDatabase) {
    const { rows } = await db.raw("select current_database() as name")
    if (rows[0].name !== options.expectDatabase) return { refused: "wrong_database", moved: 0, places: {}, left: {} }
  }
  const places: Record<string, number> = {}
  let left: Record<string, number> = {}
  if (!options.confirm) {
    for (const place of ADDRESS_PLACES) places[label(place)] = await count(db, place, from)
    left = await leftOver(db, from)
  } else {
    await db.transaction(async (trx) => {
      await trx.raw("set local lock_timeout = '15s'")
      // Nobody may change a photo between the copy of the notes and their return; reading stays possible.
      await trx.raw(`lock table image, product, ${NOTES} in share row exclusive mode`)
      await trx.raw(`create temporary table moved_photo_notes on commit drop as select id, data from ${NOTES}`)
      for (const place of ADDRESS_PLACES) {
        const column = quoted(place.column)
        if (place.table === NOTES) {
          places[label(place)] = await count(trx, { ...place, table: "moved_photo_notes" }, from)
          await trx.raw(`update ${NOTES} note set data = replace(kept.data::text, '"' || ?::text, '"' || ?::text)::jsonb from moved_photo_notes kept where kept.id = note.id`, [from, to])
          continue
        }
        const changed = place.json
          ? `replace(${column}::text, '"' || ?::text, '"' || ?::text)::jsonb`
          : `?::text || substr(${column}, length(?::text) + 1)`
        const { rowCount } = await trx.raw(`update ${quoted(place.table)} set ${column} = ${changed} where ${holds(place)}`, place.json ? [from, to, from] : [to, from, from])
        places[label(place)] = rowCount ?? 0
      }
      for (const place of ADDRESS_PLACES) if (await count(trx, place, from)) throw new Error("addresses_left")
      // Still inside: when anything fails up to here, nothing was changed.
      left = await leftOver(trx, from)
    })
  }
  return { moved: Object.values(places).reduce((sum, n) => sum + n, 0), places, left }
}

/** `medusa exec` drops arguments after the script path; read them from argv like the other scripts here. */
export function moveScriptArgs(args: string[], argv = process.argv): string[] {
  const execIndex = argv.indexOf("exec")
  const raw = execIndex >= 0 && argv[execIndex + 1]?.endsWith(SCRIPT) ? argv.slice(execIndex + 2) : args
  return raw.filter((arg) => arg !== "--")
}

export default async function run({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  let options: MoveOptions
  try {
    options = parseMoveArgs(moveScriptArgs(args ?? []))
    const result = await movePhotoAddresses(container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as AddressDatabase, options)
    if (result.refused) throw new Error(result.refused)
    for (const [place, n] of Object.entries(result.places)) if (n) logger.info(`${place}: ${n}`)
    for (const [place, n] of Object.entries(result.left)) logger.warn(`${place}: ${n} still hold the old address; this script does not change them`)
    if (!result.moved) logger.warn(`No stored address begins with ${options.from}: they were moved before, or --from is mistyped.`)
    logger.info(options.confirm ? `${result.moved} rows moved.` : `${result.moved} rows would move. Nothing was changed; add --confirm --expect-database <name>.`)
  } catch (error) {
    // Database errors can quote stored values, so only this script's own words are printed.
    const own = /^[a-z_]+(?::|$)/.test((error as Error)?.message ?? "") ? (error as Error).message : "failed"
    logger.error(`${own}. Nothing was changed.`)
    process.exitCode = 1
    return
  }
  if (!options.confirm) return
  const search = container.resolve(Modules.SEARCH, { allowUnregistered: true })
  if (!search) return
  try {
    // In place: Medusa's own "Reindex" button builds a second table instead, which nothing here needs.
    await search.reindex({ index: "product", strategy: "in_place" })
    logger.info("The product search of the staff pages has the new addresses.")
  } catch {
    logger.error("The addresses are moved. Only the product search of the staff pages could not be renewed; run this again.")
    process.exitCode = 1
  }
}
