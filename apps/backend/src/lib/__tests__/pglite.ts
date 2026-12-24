import { PGlite, type PGliteOptions } from "@electric-sql/pglite"
import { Blob } from "node:buffer"
import { readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

/**
 * Time limit for the step that starts an in-process Postgres (PGlite), and only that step: a suite boots PGlite in its
 * own `beforeAll` with this limit, and the schema, rows and assertions after it keep their own limits. A fresh
 * `new PGlite()` compiles the WASM build and runs initdb: about 1 s on an idle machine, 10 to 20 s measured on a loaded
 * shared machine. A boot through `newPGlite()` restores a template instead (about 2 s on the same loaded machine).
 */
export const PGLITE_TIMEOUT_MS = 120_000

/** A partial template older than this was left by a crashed worker; a live build takes seconds. */
const PARTIAL_MAX_AGE_MS = 60 * 60 * 1000

function pgliteVersion(): string {
  // The package exports no ./package.json; read it next to the resolved entry (dist/...).
  const pkg = join(dirname(require.resolve("@electric-sql/pglite")), "..", "package.json")
  return String(JSON.parse(readFileSync(pkg, "utf8")).version).replace(/[^0-9A-Za-z.-]/g, "")
}

/** The shared template: the data directory of a freshly initialised PGlite, one per PGlite version. */
function defaultTemplateFile(): string {
  return join(tmpdir(), `rf-unit-pglite-${pgliteVersion()}.tar`)
}

/** Deletes `<file>.<pid>.<ms>` partials that a crashed worker left behind, once they are old enough to be dead. */
function removeStalePartials(file: string): void {
  const prefix = `${basename(file)}.`
  const pattern = /^\d+\.\d+$/
  let names: string[]
  try {
    names = readdirSync(dirname(file))
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !pattern.test(name.slice(prefix.length))) continue
    const path = join(dirname(file), name)
    try {
      if (Date.now() - statSync(path).mtimeMs > PARTIAL_MAX_AGE_MS) unlinkSync(path)
    } catch {
      // Another worker removed or renamed it first.
    }
  }
}

function readTemplate(file: string): Buffer | null {
  try {
    return readFileSync(file)
  } catch {
    return null
  }
}

/**
 * Stores a template: written to a private name and renamed over `file`, so another process never sees half a file;
 * two workers that race simply replace the same template twice.
 */
export function writeTemplate(file: string, bytes: Buffer): void {
  const partial = `${file}.${process.pid}.${Date.now()}`
  writeFileSync(partial, bytes)
  renameSync(partial, file)
}

/** Runs initdb once and returns the data directory as bytes. */
async function initdbBytes(): Promise<Buffer> {
  const fresh = new PGlite()
  await fresh.waitReady
  const dump = await fresh.dumpDataDir("none")
  await fresh.close()
  return Buffer.from(await dump.arrayBuffer())
}

async function boot(options: Omit<PGliteOptions, "loadDataDir">, bytes: Buffer): Promise<PGlite> {
  const pg = new PGlite({ ...options, loadDataDir: new Blob([bytes]) as never })
  try {
    await pg.waitReady
    return pg
  } catch (error) {
    await pg.close().catch(() => undefined)
    throw error
  }
}

/**
 * Null when the template bytes start a plain PGlite (no caller options), else the error they fail with. Tells a bad
 * template apart from a boot that failed because of the caller's options (an extension that does not load). With no
 * options the failed boot already was that plain boot, so its error is the answer and nothing is booted again.
 */
async function templateFailure(
  bytes: Buffer,
  options: Omit<PGliteOptions, "loadDataDir">,
  error: unknown
): Promise<unknown> {
  if (Object.keys(options).length === 0) return error
  try {
    await (await boot({}, bytes)).close()
    return null
  } catch (alone) {
    return alone
  }
}

/**
 * A ready PGlite, identical to `new PGlite(options)` after initdb, booted from the shared template. When a boot fails,
 * the template is first booted alone: if it starts, the caller's options caused the failure, and that original error
 * is rethrown with the cache left untouched. Only a template that cannot start alone (truncated by a disk fault, or
 * not ours) is deleted, rebuilt once and tried again; if the rebuilt one cannot start alone either, the error names the
 * cache file. `cache.file` replaces the shared file and `cache.build` replaces initdb (tests of this helper only).
 */
export async function newPGlite(
  options: Omit<PGliteOptions, "loadDataDir"> = {},
  cache: { file?: string; build?: () => Promise<Buffer> } = {}
): Promise<PGlite> {
  const file = cache.file ?? defaultTemplateFile()
  const build = cache.build ?? initdbBytes
  removeStalePartials(file)
  const cached = readTemplate(file)
  if (cached) {
    try {
      return await boot(options, cached)
    } catch (error) {
      if ((await templateFailure(cached, options, error)) === null) throw error
      try {
        unlinkSync(file)
      } catch {
        // Another worker already replaced it.
      }
    }
  }
  const bytes = await build()
  try {
    writeTemplate(file, bytes)
  } catch {
    // The cache is only a speed-up: a full disk or a read-only folder costs the next worker an initdb, not this boot.
  }
  try {
    return await boot(options, bytes)
  } catch (error) {
    const bad = await templateFailure(bytes, options, error)
    if (bad === null) throw error
    const failure = new Error(
      `PGlite could not start from the template cache file ${file}, even after rebuilding it: ${(bad as Error)?.message ?? bad}`
    )
    Object.assign(failure, { cause: bad })
    throw failure
  }
}
