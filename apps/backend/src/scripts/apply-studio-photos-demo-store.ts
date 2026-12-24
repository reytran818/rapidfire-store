import type { ExecArgs } from "@medusajs/framework/types"
import { parse } from "csv-parse/sync"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { demoImage } from "../lib/studio-photos/demo-image"
import { imageFileName, readPhotoState, type PhotoProduct, type PhotoUpload } from "./apply-studio-photos-rules"
import {
  checkDatabaseIdentity,
  cutoutFile,
  manifestAssetDir,
  parsePhotoOptions,
  photoSwitchRuntime,
  runPhotoSwitch,
  type PhotoOptions,
  type PhotoServices,
} from "./apply-studio-photos"

// For a catalog whose photos are served by the demo image store (/demo-api/images/<sha>.webp),
// such as the hosted preview. The approved cut-outs cannot be uploaded there through the File
// module, so this runs the same photo switch (every digest, alpha, approval, publication and
// revision check of apply-studio-photos.ts) but points each product at the cut-out's demo store
// URL, which must already be in the demo snapshot being deployed.
//
// No column of the demo manifest is trusted. Before anything is written, every row is rebuilt
// from bytes: its approval row (by legacy file name, from --approval), the original (hash equals
// the approved source digest and its demo encoding is the row's `file`), the approved master
// (digest equals the approval) and the master's demo encoding (equals `demo_cutout_file` and the
// snapshot's bytes). Any mismatch refuses the whole run with nothing changed. The target database
// must be the one named by --expect-database and hold the --expect-handle product.
//
// medusa exec ./src/scripts/apply-studio-photos-demo-store.ts -- --manifest <apply-demo-store.csv>
//   --approval <apply-rollout.csv> --originals <legacy uploads dir> --include-needs-review
//   --demo-base-url https://<demo host>/demo-api/images/ --demo-snapshot <dir>
//   --expect-database <name> --expect-handle <published handle>
// Add --confirm to write. Back up the target database first. Revert with apply-studio-photos.ts.

export type DemoStoreOptions = { base: string; snapshot: string; approval: string; originals: string }
const digestPattern = /^[a-f0-9]{64}$/
const demoNamePattern = /^[a-f0-9]{64}\.webp$/
const demoColumns = ["file", "source_sha256", "products", "status", "reasons", "master_webp_sha256",
  "master_png_sha256", "legacy_file", "demo_cutout_file", "demo_cutout_master_sha256"]

export function parseDemoStoreArgs(args: string[]): { demo: DemoStoreOptions; rest: string[] } {
  const rest: string[] = []
  const values: Record<string, string | undefined> = {}
  const own = ["--demo-base-url", "--demo-snapshot", "--approval", "--originals"]
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (own.includes(arg)) {
      const value = args[++i]
      values[arg] = value && !value.startsWith("--") ? value : undefined
    } else if (arg === "--revert") throw new Error("revert_with_apply_studio_photos")
    else if (arg === "--match-by-handle") throw new Error("argument_invalid")
    else rest.push(arg)
  }
  const base = values["--demo-base-url"]
  let url: URL | null = null
  try {
    url = base ? new URL(base) : null
  } catch {}
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    !url.pathname.endsWith("/demo-api/images/") || url.href !== base) throw new Error("demo_base_url_invalid")
  const snapshot = values["--demo-snapshot"]
  if (!snapshot) throw new Error("demo_snapshot_required")
  const approval = values["--approval"]
  if (!approval) throw new Error("approval_required")
  const originals = values["--originals"]
  if (!originals) throw new Error("originals_required")
  return { demo: { base: url.href, snapshot, approval, originals }, rest }
}

/** Medusa's argument parser consumes unknown flags; recover only this script's raw tail. */
export function demoStoreScriptArgs(args: string[], argv = process.argv): string[] {
  const execIndex = argv.indexOf("exec")
  if (execIndex >= 0 && argv[execIndex + 1]?.endsWith("apply-studio-photos-demo-store.ts")) {
    return argv.slice(execIndex + 2).filter((arg) => arg !== "--")
  }
  return args
}

async function readCsv(file: string, required: string[]): Promise<Record<string, string>[]> {
  let columns: string[] = []
  let rows: Record<string, string>[]
  try {
    rows = parse(await fs.readFile(file, "utf8"), {
      bom: true, skip_empty_lines: true,
      columns: (header: string[]) => (columns = header),
    })
  } catch {
    throw new Error("demo_manifest_invalid")
  }
  if (required.some((c) => !columns.includes(c))) throw new Error("demo_manifest_invalid")
  return rows
}

const handles = (value: string) => new Set(value.split("|").map((h) => h.trim()).filter(Boolean))
const reasonKey = (value: string) => [...handles(value)].sort().join("|")
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x))
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

export type DemoStoreProblem = { line: number; reason: string }

/**
 * Rebuilds every demo manifest row from bytes and returns the verified master digest -> demo
 * store name map, or the problems (CSV line and reason only). Problems refuse the whole run.
 */
export async function verifyDemoStoreManifest(
  demo: Pick<DemoStoreOptions, "approval" | "originals" | "snapshot">,
  options: Pick<PhotoOptions, "manifest" | "recipe">,
): Promise<{ names: Map<string, string>; masters: Map<string, string>; files: Set<string>; rows: number; problems: DemoStoreProblem[] }> {
  const problems: DemoStoreProblem[] = []
  const approvals = await readCsv(demo.approval, ["file", "source_sha256", "products", "status", "reasons", "master_webp_sha256", "master_png_sha256"])
  const approvalByFile = new Map<string, Record<string, string>>()
  approvals.forEach((row, index) => {
    if (!row.file || path.basename(row.file) !== row.file || approvalByFile.has(row.file)) {
      problems.push({ line: index + 2, reason: "approval_row_invalid" })
      return
    }
    approvalByFile.set(row.file, row)
  })
  const rows = await readCsv(options.manifest!, demoColumns)
  const assetDir = await manifestAssetDir(options as PhotoOptions)
  const names = new Map<string, string>()
  const masters = new Map<string, string>()
  const files = new Set<string>()
  const legacySeen = new Set<string>()
  const encoded = new Map<string, Promise<{ name: string; data: Buffer }>>()
  const encode = (key: string, bytes: Buffer) => {
    if (!encoded.has(key)) encoded.set(key, demoImage(bytes))
    return encoded.get(key)!
  }
  for (const [index, row] of rows.entries()) {
    const line = index + 2
    const problem = (reason: string) => problems.push({ line, reason })
    if (!demoNamePattern.test(row.file ?? "") || !demoNamePattern.test(row.demo_cutout_file ?? "") ||
      !digestPattern.test(row.source_sha256 ?? "") || !digestPattern.test(row.master_webp_sha256 ?? "") ||
      !digestPattern.test(row.master_png_sha256 ?? "") || !digestPattern.test(row.demo_cutout_master_sha256 ?? "")) {
      problem("row_invalid")
      continue
    }
    if (files.has(row.file)) {
      problem("file_ambiguous")
      continue
    }
    files.add(row.file)
    // 1. Approval: every legacy file named must be an approved row agreeing on source, masters,
    //    status and reasons; the row's products must be exactly their union.
    const legacy = [...handles(row.legacy_file ?? "")]
    if (!legacy.length || legacy.some((f) => path.basename(f) !== f)) {
      problem("legacy_file_invalid")
      continue
    }
    if (legacy.some((f) => legacySeen.has(f))) {
      problem("legacy_file_reused")
      continue
    }
    legacy.forEach((f) => legacySeen.add(f))
    const group = legacy.map((f) => approvalByFile.get(f))
    if (group.some((g) => !g)) {
      problem("not_approved")
      continue
    }
    const approved = group as Record<string, string>[]
    if (approved.some((g) => g.source_sha256 !== row.source_sha256 || g.master_webp_sha256 !== row.master_webp_sha256 ||
      g.master_png_sha256 !== row.master_png_sha256 || g.status !== row.status || reasonKey(g.reasons ?? "") !== reasonKey(row.reasons ?? "")) ||
      !sameSet(handles(row.products ?? ""), new Set(approved.flatMap((g) => [...handles(g.products ?? "")])))) {
      problem("approval_mismatch")
      continue
    }
    // 2. Originals: the approved source bytes, whose demo encoding is what the catalog names.
    let originalsOk = true
    for (const file of legacy) {
      let bytes: Buffer
      try {
        bytes = await fs.readFile(path.join(demo.originals, file))
      } catch {
        problem("original_missing")
        originalsOk = false
        break
      }
      if (sha(bytes) !== row.source_sha256) {
        problem("original_changed")
        originalsOk = false
        break
      }
      if ((await encode(`original:${row.source_sha256}`, bytes)).name !== row.file) {
        problem("file_not_original_encoding")
        originalsOk = false
        break
      }
    }
    if (!originalsOk) continue
    // 3. Master: the file the switch uploads, bound to the approval's digest.
    let asset: Awaited<ReturnType<typeof cutoutFile>>
    try {
      asset = await cutoutFile(assetDir, row.source_sha256)
    } catch {
      asset = null
    }
    if (!asset) {
      problem("master_missing")
      continue
    }
    if (asset.digest !== row[`master_${asset.extension}_sha256`]) {
      problem("master_digest_mismatch")
      continue
    }
    if (row.demo_cutout_master_sha256 !== asset.digest) {
      problem("demo_master_mismatch")
      continue
    }
    // 4. Demo cut-out: the master's own encoding, byte for byte in the snapshot.
    const cut = await encode(`master:${asset.digest}`, asset.data)
    if (cut.name !== row.demo_cutout_file) {
      problem("demo_cutout_not_master_encoding")
      continue
    }
    let stored: Buffer | null = null
    try {
      stored = await fs.readFile(path.join(demo.snapshot, "images", cut.name))
    } catch {}
    if (!stored) {
      problem("demo_image_missing")
      continue
    }
    if (!stored.equals(cut.data)) {
      problem("demo_image_differs")
      continue
    }
    if (names.has(asset.digest) && names.get(asset.digest) !== cut.name) {
      problem("demo_cutout_ambiguous")
      continue
    }
    names.set(asset.digest, cut.name)
    masters.set(row.source_sha256, asset.digest)
  }
  return { names, masters, files, rows: rows.length, problems }
}

async function holds(snapshot: string, name: string) {
  try {
    const data = await fs.readFile(path.join(snapshot, "images", name))
    return sha(data) === name.slice(0, 64)
  } catch {
    return false
  }
}

/** The one upload record a verified master may have here: its own demo store URL and id. */
export function demoStoreUploadOk(entry: Pick<PhotoUpload, "cutout_sha256" | "cutout_url" | "file_id">, base: string, names: Map<string, string>) {
  const name = names.get(entry.cutout_sha256)
  return !!name && entry.cutout_url === `${base}${name}` && entry.file_id === `demo-store:${name}`
}

/** Uploads become the verified demo store URL of the master's own encoding. */
export function demoStoreFiles(demo: Pick<DemoStoreOptions, "base" | "snapshot">, names: Map<string, string>): PhotoServices["files"] {
  return {
    createFiles: async (file) => {
      const master = sha(Buffer.from(file.content, "base64"))
      const name = names.get(master)
      if (!name) throw new Error("demo_cutout_unknown")
      if (!(await holds(demo.snapshot, name))) throw new Error("demo_image_missing")
      return { id: `demo-store:${name}`, url: `${demo.base}${name}` }
    },
    // Demo store images are part of the deployed snapshot: never deleted from here.
    deleteFiles: async () => {},
    // A recorded upload from another store (a File-provider URL left by apply-studio-photos.ts)
    // is never reused here. The preflight refuses it before any write; this is the backstop.
    acceptsReuse: (entry) => demoStoreUploadOk(entry, demo.base, names),
  }
}

/**
 * A URL naming a manifest file or a verified cut-out (found with the importer's own
 * imageFileName, so a query string or percent-encoding cannot hide it) must be exactly the
 * canonical demo store URL; anything else means the base is wrong or the URL was altered.
 */
export function demoStoreUrlProblem(url: string | null | undefined, base: string, candidates: Set<string>): string | null {
  if (!url) return null
  const name = imageFileName(url)
  if (!name || !candidates.has(name)) return null
  return url === `${base}${name}` ? null : "demo_base_url_mismatch"
}

/**
 * The catalog's current demo store URLs must be on --demo-base-url: a manifest file name seen on
 * another host means the base is wrong, and the run stops while it is still only reading.
 */
export function demoStoreProducts(products: PhotoServices["products"], base: string, candidates: Set<string>): PhotoServices["products"] {
  const onBase = (url: string | null | undefined) => {
    const problem = demoStoreUrlProblem(url, base, candidates)
    if (problem) throw new Error(problem)
  }
  return {
    isPublished: products.isPublished,
    listProducts: async (filters, config) => {
      const page = await products.listProducts(filters, config)
      for (const product of page) {
        onBase(product.thumbnail)
        for (const image of product.images ?? []) onBase(image.url)
      }
      return page
    },
  }
}

/**
 * Every recorded upload and active mutation the switch could reuse or restore, checked before
 * any write: an upload of a verified master must be its demo store URL, a recorded source must
 * still map to the same master, and every recorded URL naming a demo file must be canonical.
 * Returns problem counts by reason (product ids are not logged).
 */
export async function preflightDemoStoreRecords(
  services: Pick<PhotoServices, "products" | "ledger">,
  base: string,
  verified: { names: Map<string, string>; masters: Map<string, string>; files: Set<string> },
): Promise<Map<string, number>> {
  const candidates = new Set([...verified.files, ...verified.names.values()])
  const problems = new Map<string, number>()
  const add = (reason: string) => problems.set(reason, (problems.get(reason) ?? 0) + 1)
  for (let offset = 0; ; offset += 100) {
    const page = await services.products.listProducts({}, { skip: offset, take: 100, relations: ["images"], order: { id: "ASC" } })
    for (const listed of page) {
      const product: PhotoProduct = { ...listed, photoState: await services.ledger.getState(listed) }
      let state
      try {
        state = readPhotoState(product)
      } catch {
        add("photo_state_invalid")
        continue
      }
      if (!state) continue
      for (const upload of state.uploads) {
        const master = verified.masters.get(upload.source_sha256)
        if (master && master !== upload.cutout_sha256) add("photo_recipe_changed")
        else if (verified.names.has(upload.cutout_sha256) && !demoStoreUploadOk(upload, base, verified.names)) add("upload_record_incompatible")
        else if (demoStoreUrlProblem(upload.cutout_url, base, candidates)) add("upload_record_incompatible")
      }
      const mutations = [...Object.values(state.active.images), ...(state.active.thumbnail ? [state.active.thumbnail] : [])]
      for (const m of mutations) {
        if (demoStoreUrlProblem(m.original_url, base, candidates) || demoStoreUrlProblem(m.cutout_url, base, candidates)) add("active_record_incompatible")
        // An active cut-out is either this run's demo store URL or a record this run must not keep.
        else if (![...verified.names.values()].some((n) => m.cutout_url === `${base}${n}`)) add("active_record_incompatible")
      }
    }
    if (page.length < 100) break
  }
  return problems
}

type Runtime = Pick<ReturnType<typeof photoSwitchRuntime>, "services" | "withLock" | "database"> & {
  logger: { info: (line: string) => void; error: (line: string) => void }
}

/** Identity, then byte verification, then the switch. Returns null when refused (nothing written). */
export async function runDemoStore(runtime: Runtime, demo: DemoStoreOptions, options: PhotoOptions) {
  const { logger, services, withLock, database } = runtime
  const identity = await checkDatabaseIdentity(database, options, { handle: true })
  if (identity.reason !== null) {
    logger.error(`${identity.reason}: nothing was changed`)
    return null
  }
  logger.info(identity.line)
  const verified = await verifyDemoStoreManifest(demo, options)
  if (verified.problems.length) {
    const byReason = new Map<string, number[]>()
    for (const p of verified.problems) byReason.set(p.reason, [...(byReason.get(p.reason) ?? []), p.line])
    for (const [reason, lines] of byReason)
      logger.error(`demo_manifest_refused ${reason}: ${lines.length} rows (CSV lines ${lines.slice(0, 20).join(", ")}${lines.length > 20 ? ", ..." : ""})`)
    logger.error("demo_manifest_refused: nothing was changed")
    return null
  }
  logger.info(`demo manifest verified from bytes: ${verified.rows} rows, ${verified.names.size} cut-outs`)
  const candidates = new Set([...verified.files, ...verified.names.values()])
  const switchServices: PhotoServices = {
    ...services,
    products: demoStoreProducts(services.products, demo.base, candidates),
    files: demoStoreFiles(demo, verified.names),
  }
  return withLock(async () => {
    // Inside the lock, so no other photo run can add a record between this check and the switch.
    const problems = await preflightDemoStoreRecords(switchServices, demo.base, verified)
    if (problems.size) {
      for (const [reason, count] of problems) logger.error(`demo_records_refused ${reason}: ${count} records`)
      logger.error("demo_records_refused: nothing was changed")
      return null
    }
    return runPhotoSwitch(switchServices, options)
  })
}

export default async function applyStudioPhotosDemoStore({ container, args }: ExecArgs) {
  const { demo, rest } = parseDemoStoreArgs(demoStoreScriptArgs(args))
  const options = parsePhotoOptions(rest)
  const runtime = photoSwitchRuntime(container)
  const counts = await runDemoStore(runtime, demo, options)
  if (!counts) {
    process.exitCode = 1
    return
  }
  runtime.logger.info(JSON.stringify(counts))
}
