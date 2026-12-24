import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import sharp from "sharp"
import { demoImage } from "../../lib/studio-photos/demo-image"
import {
  HERO_PROVENANCE_KEY,
  heroScriptArgs,
  legacyFileOf,
  parseHeroArgs,
  planHeroApply,
  planHeroRevert,
  demoBaseProblem,
  failureMessage,
  HERO_ROW_COUNT,
  NO_EVENTS_LINE,
  runHeroSwitch,
  verifyHeroManifest,
  type HeroCategory,
  type HeroDatabase,
  type HeroRow,
} from "../apply-category-heroes-demo-store"

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const base = "https://demo.example.com/demo-api/images/"
const legacy = (file: string) => `http://localhost:9100/static/legacy/uploads/${file}`

async function picture(seed: number): Promise<Buffer> {
  const width = 40
  const height = 30
  const pixels = Buffer.alloc(width * height * 3)
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * seed) % 256
  return sharp(pixels, { raw: { width, height, channels: 3 } }).webp({ lossless: true }).toBuffer()
}

type Fixture = { dir: string; originals: string; demoFiles: string; manifest: string; rows: HeroRow[] }

async function fixture(): Promise<Fixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rf-hero-"))
  const originals = path.join(dir, "originals")
  const demoFiles = path.join(dir, "hero")
  await fs.mkdir(originals)
  await fs.mkdir(demoFiles)
  const rows: HeroRow[] = []
  for (const [index, handle] of ["flower", "edibles", "vapes", "extracts", "pre-rolls", "accessories"].entries()) {
    const bytes = await picture(index + 3)
    const legacyFile = `17840000000${index}-abc${index}.webp`
    await fs.writeFile(path.join(originals, legacyFile), bytes)
    const encoded = await demoImage(bytes)
    await fs.writeFile(path.join(demoFiles, encoded.name), encoded.data)
    rows.push({ category_id: `pcat_${handle}`, handle, legacy_file: legacyFile, source_sha256: sha(bytes), demo_file: encoded.name })
  }
  const manifest = path.join(dir, "manifest.json")
  await fs.writeFile(manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows }))
  return { dir, originals, demoFiles, manifest, rows }
}

const categoriesFor = (rows: HeroRow[]): HeroCategory[] => rows.map((row) => ({
  id: row.category_id, handle: row.handle, deleted_at: null,
  metadata: { hero_image: legacy(row.legacy_file), brands: ["Kept"] },
}))

class MemoryDatabase implements HeroDatabase {
  writes = 0
  demoBases: string[] = [base]
  failFingerprintAfterCommit = false
  failCommit = false
  committed = false
  constructor(public name: string, public rows: HeroCategory[]) {}
  async currentDatabase() { return this.name }
  async fingerprint() {
    if (this.committed && this.failFingerprintAfterCommit) throw new Error("connection terminated")
    return "fp"
  }
  async transaction<T>(fn: Parameters<HeroDatabase["transaction"]>[0]): Promise<T> {
    const copy = structuredClone(this.rows)
    const tx = {
      lock: async (ids: string[] | null) => structuredClone(copy.filter((c) => ids ? ids.includes(c.id) : !!c.metadata && HERO_PROVENANCE_KEY in c.metadata)),
      demoStoreBases: async () => [...this.demoBases],
      write: async (id: string, expected: string, hero: string, provenance: Record<string, unknown> | null) => {
        const row = copy.find((c) => c.id === id && !c.deleted_at)
        if (!row || row.metadata?.hero_image !== expected) return 0
        this.writes++
        const metadata = { ...row.metadata, hero_image: hero }
        if (provenance) metadata[HERO_PROVENANCE_KEY] = provenance
        else delete metadata[HERO_PROVENANCE_KEY]
        row.metadata = metadata
        return 1
      },
    }
    const result = await fn(tx as never)
    if (this.failCommit) throw new Error("connection lost during commit")
    this.rows = copy
    this.committed = true
    return result as T
  }
}

describe("arguments", () => {
  const apply = ["--manifest", "m.json", "--originals", "o", "--demo-files", "h", "--demo-base-url", base, "--expect-database", "rf_preview"]
  it("always requires the expected database, also for a dry run and a revert", () => {
    expect(parseHeroArgs(apply)).toMatchObject({ mode: "apply", confirm: false, expectDatabase: "rf_preview", base })
    expect(() => parseHeroArgs(apply.slice(0, -2))).toThrow("expect_database_required")
    expect(() => parseHeroArgs(["--revert"])).toThrow("expect_database_required")
    expect(parseHeroArgs(["--revert", "--expect-database", "rf_preview", "--confirm"])).toMatchObject({ mode: "revert", confirm: true })
  })
  it("refuses a missing input, a non-demo base, a revert carrying a manifest and unknown flags", () => {
    for (const flag of ["--manifest", "--originals", "--demo-files"]) {
      const i = apply.indexOf(flag)
      expect(() => parseHeroArgs([...apply.slice(0, i), ...apply.slice(i + 2)])).toThrow(`${flag.slice(2).replace("-", "_")}_required`)
    }
    const swap = (value: string) => apply.map((a) => (a === base ? value : a))
    expect(() => parseHeroArgs(swap("http://demo.example.com/demo-api/images/"))).toThrow("demo_base_url_invalid")
    expect(() => parseHeroArgs(swap("https://demo.example.com/static/"))).toThrow("demo_base_url_invalid")
    expect(() => parseHeroArgs(swap("https://demo.example.com/demo-api/images/?x=1"))).toThrow("demo_base_url_invalid")
    expect(() => parseHeroArgs(["--revert", "--manifest", "m.json", "--expect-database", "x"])).toThrow("revert_takes_no_manifest")
    expect(() => parseHeroArgs([...apply, "--force"])).toThrow("argument_invalid")
  })
  it("refuses a flag given twice instead of letting the last one win", () => {
    expect(() => parseHeroArgs([...apply, "--expect-database", "rapidfire_medusa"])).toThrow("argument_invalid")
    expect(() => parseHeroArgs(["--revert", "--expect-database", "rf_preview", "--expect-database", "rf_preview"])).toThrow("argument_invalid")
    expect(() => parseHeroArgs([...apply, "--demo-base-url", base])).toThrow("argument_invalid")
    expect(() => parseHeroArgs([...apply, "--confirm", "--confirm"])).toThrow("argument_invalid")
  })
  it("recovers its own raw tail from medusa exec", () => {
    expect(heroScriptArgs([], ["node", "medusa", "exec", "./src/scripts/apply-category-heroes-demo-store.ts", "--", "--revert", "--expect-database", "x"]))
      .toEqual(["--revert", "--expect-database", "x"])
    expect(heroScriptArgs(["--confirm"], ["node", "medusa", "exec", "other.ts"])).toEqual(["--confirm"])
  })
})

describe("manifest verified from bytes", () => {
  it("accepts a manifest whose every column matches the bytes", async () => {
    const f = await fixture()
    const verified = await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)
    expect(verified.problems).toEqual([])
    expect(verified.rows).toEqual(f.rows)
  })
  it("refuses a swapped mapping (each category given the other's picture)", async () => {
    const f = await fixture()
    const [a, b] = f.rows
    const swapped = [{ ...a, legacy_file: b.legacy_file, source_sha256: b.source_sha256, demo_file: b.demo_file }, { ...b, legacy_file: a.legacy_file, source_sha256: a.source_sha256, demo_file: a.demo_file }, ...f.rows.slice(2)]
    await fs.writeFile(f.manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows: swapped }))
    // The bytes agree with each row, so the manifest passes; the catalog check is what refuses it.
    const verified = await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)
    expect(verified.problems).toEqual([])
    const plan = planHeroApply(verified.rows, categoriesFor(f.rows), base)
    expect(plan.problems.map((p) => p.reason)).toEqual(["hero_file_mismatch", "hero_file_mismatch"])
  })
  it("refuses a demo name that is not the encoding of the source, a wrong source digest and a tampered demo file", async () => {
    const f = await fixture()
    const [a, b] = f.rows
    await fs.writeFile(f.manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows: [{ ...a, demo_file: `${"e".repeat(64)}.webp` }, { ...b, source_sha256: "0".repeat(64) }, ...f.rows.slice(2)] }))
    expect((await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems).toEqual([
      { row: 1, reason: "demo_encoding_mismatch" },
      { row: 2, reason: "source_digest_mismatch" },
    ])
    await fs.writeFile(f.manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows: f.rows }))
    await fs.writeFile(path.join(f.demoFiles, a.demo_file), Buffer.from("tampered"))
    expect((await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems).toEqual([{ row: 1, reason: "demo_file_mismatch" }])
    await fs.rm(path.join(f.demoFiles, a.demo_file))
    expect((await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems).toEqual([{ row: 1, reason: "demo_file_missing" }])
  })
  it("refuses a manifest without exactly the six category rows", async () => {
    const f = await fixture()
    expect(HERO_ROW_COUNT).toBe(6)
    await fs.writeFile(f.manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows: f.rows.slice(0, 5) }))
    expect((await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems).toEqual([{ row: 0, reason: "manifest_row_count" }])
    await fs.writeFile(f.manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows: [...f.rows, f.rows[0]] }))
    expect((await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems).toEqual([{ row: 0, reason: "manifest_row_count" }])
  })
  it("refuses duplicates, path tricks, a missing original and an unreadable manifest", async () => {
    const f = await fixture()
    const [a, b] = f.rows
    await fs.writeFile(f.manifest, JSON.stringify({ version: 1, recipe: "demo-image", rows: [a, { ...b, category_id: a.category_id }, { ...b, legacy_file: "../x.webp" }, { ...b, legacy_file: "gone.webp", category_id: "pcat_3", handle: "x", demo_file: `${"f".repeat(64)}.webp` }, ...f.rows.slice(4)] }))
    const reasons = (await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems.map((p) => p.reason)
    expect(reasons).toEqual(expect.arrayContaining(["duplicate_category", "row_invalid", "original_missing"]))
    await fs.writeFile(f.manifest, "{not json")
    expect((await verifyHeroManifest(f.manifest, f.originals, f.demoFiles)).problems).toEqual([{ row: 0, reason: "manifest_invalid" }])
  })
})

describe("plans", () => {
  const row: HeroRow = { category_id: "pcat_a", handle: "flower", legacy_file: "1-a.webp", source_sha256: "a".repeat(64), demo_file: `${"b".repeat(64)}.webp` }
  const target = base + row.demo_file
  it("reads the legacy file name only from a plain absolute address", () => {
    expect(legacyFileOf(legacy("1-a.webp"))).toBe("1-a.webp")
    expect(legacyFileOf("https://cdn.example.com/uploads/1-a.webp")).toBe("1-a.webp")
    for (const bad of [legacy("1-a.webp?v=1"), legacy("1-a.webp#x"), legacy("1%2Da.webp"), "/static/legacy/uploads/1-a.webp", "ftp://x/1-a.webp", 42]) expect(legacyFileOf(bad)).toBeNull()
  })
  it("refuses a missing or renamed category and a picture it did not expect", () => {
    const cat = (over: Partial<HeroCategory>): HeroCategory => ({ id: "pcat_a", handle: "flower", deleted_at: null, metadata: { hero_image: legacy("1-a.webp") }, ...over })
    expect(planHeroApply([row], [], base).problems).toEqual([{ category_id: "pcat_a", reason: "category_missing" }])
    expect(planHeroApply([row], [cat({ deleted_at: "2026-01-01" })], base).problems[0].reason).toBe("category_missing")
    expect(planHeroApply([row], [cat({ handle: "edibles" })], base).problems[0].reason).toBe("handle_mismatch")
    expect(planHeroApply([row], [cat({ metadata: {} })], base).problems[0].reason).toBe("hero_missing")
    expect(planHeroApply([row], [cat({ metadata: { hero_image: target } })], base).problems[0].reason).toBe("hero_untracked")
    const ok = planHeroApply([row], [cat({})], base)
    expect(ok.problems).toEqual([])
    expect(ok.writes).toEqual([{ id: "pcat_a", expected: legacy("1-a.webp"), hero: target, provenance: { version: 1, previous: legacy("1-a.webp"), applied: target, legacy_file: "1-a.webp", source_sha256: row.source_sha256, demo_file: row.demo_file } }])
  })
  it("is unchanged once applied and refuses a provenance that disagrees with the manifest", () => {
    const provenance = { version: 1, previous: legacy("1-a.webp"), applied: target, legacy_file: "1-a.webp", source_sha256: row.source_sha256, demo_file: row.demo_file }
    const cat = (metadata: Record<string, unknown>): HeroCategory => ({ id: "pcat_a", handle: "flower", deleted_at: null, metadata })
    expect(planHeroApply([row], [cat({ hero_image: target, [HERO_PROVENANCE_KEY]: provenance })], base)).toEqual({ writes: [], unchanged: 1, problems: [], skipped: [] })
    expect(planHeroApply([row], [cat({ hero_image: "https://x.example.com/y.webp", [HERO_PROVENANCE_KEY]: provenance })], base).problems[0].reason).toBe("provenance_mismatch")
    expect(planHeroApply([row], [cat({ hero_image: target, [HERO_PROVENANCE_KEY]: { ...provenance, source_sha256: "c".repeat(64) } })], base).problems[0].reason).toBe("provenance_mismatch")
  })
  it("reverts exactly to the stored previous address and refuses a picture changed since", () => {
    const provenance = { version: 1, previous: legacy("1-a.webp"), applied: target, legacy_file: "1-a.webp", source_sha256: row.source_sha256, demo_file: row.demo_file }
    const cat = (metadata: Record<string, unknown>): HeroCategory => ({ id: "pcat_a", handle: "flower", deleted_at: null, metadata })
    expect(planHeroRevert([cat({ hero_image: target, [HERO_PROVENANCE_KEY]: provenance })])).toEqual({ writes: [{ id: "pcat_a", expected: target, hero: legacy("1-a.webp"), provenance: null }], unchanged: 0, problems: [], skipped: [] })
    expect(planHeroRevert([cat({ hero_image: "https://x.example.com/new.webp", [HERO_PROVENANCE_KEY]: provenance })]).problems[0].reason).toBe("hero_changed_since_apply")
    expect(planHeroRevert([cat({ hero_image: target, [HERO_PROVENANCE_KEY]: "junk" })]).problems[0].reason).toBe("provenance_invalid")
  })
  it("skips and reports a soft-deleted category in a revert instead of refusing the others", () => {
    const provenance = { version: 1, previous: legacy("1-a.webp"), applied: target, legacy_file: "1-a.webp", source_sha256: row.source_sha256, demo_file: row.demo_file }
    const plan = planHeroRevert([
      { id: "pcat_a", handle: "flower", deleted_at: "2026-12-01", metadata: { hero_image: target, [HERO_PROVENANCE_KEY]: provenance } },
      { id: "pcat_b", handle: "vapes", deleted_at: null, metadata: { hero_image: target, [HERO_PROVENANCE_KEY]: provenance } },
    ])
    expect(plan.problems).toEqual([])
    expect(plan.skipped).toEqual([{ category_id: "pcat_a", reason: "category_deleted" }])
    expect(plan.writes.map((w) => w.id)).toEqual(["pcat_b"])
  })
  it("confirms the demo base against the catalog's own demo store thumbnails", () => {
    expect(demoBaseProblem([base], base)).toBeNull()
    expect(demoBaseProblem([], base)).toBe("demo_host_unconfirmed")
    expect(demoBaseProblem(["https://demo-stor.example.com/demo-api/images/"], base)).toBe("demo_base_url_mismatch")
    expect(demoBaseProblem([base, "https://other.example.com/demo-api/images/"], base)).toBe("demo_base_url_mismatch")
  })
})

describe("run", () => {
  const logs = () => {
    const lines: string[] = []
    return { lines, log: (line: string) => lines.push(line) }
  }
  it("refuses a wrong database with nothing read or changed", async () => {
    const f = await fixture()
    const db = new MemoryDatabase("rapidfire_medusa", categoriesFor(f.rows))
    const before = structuredClone(db.rows)
    const out = logs()
    const result = await runHeroSwitch(db, parseHeroArgs(["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]), out.log)
    expect(result).toMatchObject({ refused: "database_mismatch", written: 0 })
    expect(db.rows).toEqual(before)
    expect(db.writes).toBe(0)
  })
  it("dry runs, writes only hero_image and the provenance key, is idempotent and reverts exactly", async () => {
    const f = await fixture()
    const db = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    const original = structuredClone(db.rows)
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview"]
    const out = logs()
    expect(await runHeroSwitch(db, parseHeroArgs(args), out.log)).toMatchObject({ refused: null, planned: 6, written: 0 })
    expect(db.rows).toEqual(original)
    expect(await runHeroSwitch(db, parseHeroArgs([...args, "--confirm"]), out.log)).toMatchObject({ refused: null, planned: 6, written: 6, changed: f.rows.map((r) => r.category_id) })
    for (const [i, row] of f.rows.entries()) {
      const { hero_image, [HERO_PROVENANCE_KEY]: provenance, ...rest } = db.rows[i].metadata as Record<string, unknown>
      expect(hero_image).toBe(base + row.demo_file)
      expect(provenance).toMatchObject({ previous: legacy(row.legacy_file), applied: base + row.demo_file })
      expect(rest).toEqual({ brands: ["Kept"] })
    }
    expect(await runHeroSwitch(db, parseHeroArgs([...args, "--confirm"]), out.log)).toMatchObject({ refused: null, planned: 0, unchanged: 6, written: 0 })
    const revert = ["--revert", "--expect-database", "rf_preview"]
    expect(await runHeroSwitch(db, parseHeroArgs([...revert, "--confirm"]), out.log)).toMatchObject({ refused: null, written: 6 })
    expect(db.rows).toEqual(original)
    expect(await runHeroSwitch(db, parseHeroArgs([...revert, "--confirm"]), out.log)).toMatchObject({ refused: null, planned: 0, written: 0 })
    expect(out.lines.join("\n")).not.toMatch(/localhost|postgres:/)
  })
  it("changes nothing when any one row is refused or a write loses its compare-and-set", async () => {
    const f = await fixture()
    const cats = categoriesFor(f.rows)
    cats[1].metadata = { hero_image: legacy("someone-else.webp") }
    const db = new MemoryDatabase("rf_preview", cats)
    const before = structuredClone(db.rows)
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    expect(await runHeroSwitch(db, parseHeroArgs(args), () => {})).toMatchObject({ refused: "catalog_refused", written: 0 })
    expect(db.rows).toEqual(before)
    const racing = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    const clean = structuredClone(racing.rows)
    const realTransaction = racing.transaction.bind(racing)
    racing.transaction = (fn) => realTransaction(async (tx) => fn({ ...tx, write: async (...a: Parameters<typeof tx.write>) => (a[0] === "pcat_edibles" ? 0 : tx.write(...a)) }))
    await expect(runHeroSwitch(racing, parseHeroArgs(args), () => {})).rejects.toThrow("write_conflict")
    expect(racing.rows).toEqual(clean)
  })
  it("reverts the other five when one applied category was soft-deleted since", async () => {
    const f = await fixture()
    const db = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    const original = structuredClone(db.rows)
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    expect(await runHeroSwitch(db, parseHeroArgs(args), () => {})).toMatchObject({ written: 6 })
    db.rows[5].deleted_at = "2026-12-11T00:00:00Z"
    const out = logs()
    const result = await runHeroSwitch(db, parseHeroArgs(["--revert", "--expect-database", "rf_preview", "--confirm"]), out.log)
    expect(result).toMatchObject({ refused: null, written: 5, skipped: [f.rows[5].category_id] })
    expect(db.rows.slice(0, 5)).toEqual(original.slice(0, 5))
    expect(db.rows[5].metadata?.hero_image).toBe(base + f.rows[5].demo_file)
    expect(out.lines).toContain(`category ${f.rows[5].category_id}: category_deleted, skipped`)
  })
  it("refuses an apply whose demo base is not the host of the catalog's demo store thumbnails", async () => {
    const f = await fixture()
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    for (const [bases, reason] of [[[], "demo_host_unconfirmed"], [["https://typo.example.com/demo-api/images/"], "demo_base_url_mismatch"]] as const) {
      const db = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
      db.demoBases = [...bases]
      const before = structuredClone(db.rows)
      expect(await runHeroSwitch(db, parseHeroArgs(args), () => {})).toMatchObject({ refused: reason, written: 0 })
      expect(db.rows).toEqual(before)
      expect(db.writes).toBe(0)
    }
  })
  it("never reports committed writes as rolled back when the after fingerprint cannot be read", async () => {
    const f = await fixture()
    const db = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    db.failFingerprintAfterCommit = true
    const out = logs()
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    const result = await runHeroSwitch(db, parseHeroArgs(args), out.log)
    expect(result).toMatchObject({ refused: null, written: 6, committed: true })
    expect(out.lines).toContain("heroes after unreadable: the writes were committed")
    expect(out.lines.join("\n")).not.toMatch(/rolled back|nothing was changed/)
  })
  it("says the outcome is unknown, never rolled back, when the commit itself fails after every write", async () => {
    const f = await fixture()
    const db = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    db.failCommit = true
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    await expect(runHeroSwitch(db, parseHeroArgs(args), () => {})).rejects.toThrow("commit_outcome_unknown")
    // A dry run never writes, so a failing commit there is still a plain failure with nothing changed.
    await expect(runHeroSwitch(db, parseHeroArgs(args.slice(0, -1)), () => {})).rejects.toThrow("write_failed")
  })
  it("never calls a failure before the transaction started a rollback", async () => {
    const f = await fixture()
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    // The before fingerprint cannot be read: a refusal, no transaction opened, nothing written.
    const unreadable = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    unreadable.fingerprint = async () => { throw new Error("connection terminated") }
    let opened = false
    const realTransaction = unreadable.transaction.bind(unreadable)
    unreadable.transaction = (fn) => { opened = true; return realTransaction(fn) }
    const out = logs()
    expect(await runHeroSwitch(unreadable, parseHeroArgs(args), out.log)).toMatchObject({ refused: "fingerprint_unreadable", written: 0 })
    expect(opened).toBe(false)
    expect(out.lines).toContain("fingerprint_unreadable: nothing was changed")
    expect(out.lines.join("\n")).not.toMatch(/rolled back/)
    // BEGIN itself fails (the callback is never entered): not started, never "rolled back".
    const noBegin = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    noBegin.transaction = async () => { throw new Error("connect ECONNREFUSED") }
    let thrown: unknown
    await runHeroSwitch(noBegin, parseHeroArgs(args), () => {}).catch((e) => { thrown = e })
    expect((thrown as Error).message).toBe("transaction_not_started")
    expect(failureMessage(thrown)).toBe("transaction_not_started: the transaction never started, nothing was changed")
    expect(failureMessage(thrown)).not.toMatch(/rolled back/)
    // Any other error outside the transaction is reported neutrally, never as a rollback.
    expect(failureMessage(new Error("select ... 'secret value'"))).toBe("failed: nothing was changed")
  })
  it("prints a fixed message per failure kind and emits no events from the operator's process", async () => {
    expect(failureMessage(new Error("write_conflict"))).toBe("write_conflict: the transaction was rolled back, nothing was changed")
    expect(failureMessage(new Error("commit_outcome_unknown"))).toMatch(/^commit_outcome_unknown: .*fingerprint/)
    expect(failureMessage(new Error("write_failed"))).toBe("write_failed: the transaction was rolled back, nothing was changed")
    const source = await fs.readFile(path.join(__dirname, "..", "apply-category-heroes-demo-store.ts"), "utf8")
    expect(source).not.toMatch(/EVENT_BUS|\.emit\(|ProductCategoryWorkflowEvents/)
    expect(source).toContain(NO_EVENTS_LINE)
  })
  it("refuses a byte mismatch before reading the catalog", async () => {
    const f = await fixture()
    await fs.writeFile(path.join(f.originals, f.rows[0].legacy_file), await picture(9))
    const db = new MemoryDatabase("rf_preview", categoriesFor(f.rows))
    const args = ["--manifest", f.manifest, "--originals", f.originals, "--demo-files", f.demoFiles, "--demo-base-url", base, "--expect-database", "rf_preview", "--confirm"]
    expect(await runHeroSwitch(db, parseHeroArgs(args), () => {})).toMatchObject({ refused: "manifest_refused", written: 0 })
    expect(db.writes).toBe(0)
  })
})
