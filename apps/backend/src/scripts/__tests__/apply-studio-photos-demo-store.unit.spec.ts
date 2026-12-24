import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import { demoImage, goldenImageInput } from "../../lib/studio-photos/demo-image"
import { checkDatabaseIdentity, parsePhotoOptions, runPhotoSwitch, type DatabaseFacts } from "../apply-studio-photos"
import {
  demoStoreFiles,
  demoStoreScriptArgs,
  demoStoreUrlProblem,
  parseDemoStoreArgs,
  runDemoStore,
  verifyDemoStoreManifest,
} from "../apply-studio-photos-demo-store"
import { samePhotoSnapshot, type PhotoProduct } from "../apply-studio-photos-rules"

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const base = "https://demo.example.com/demo-api/images/"
const demoArgs = ["--demo-base-url", base, "--demo-snapshot", "snap", "--approval", "a.csv", "--originals", "orig"]

it("keeps the demo recipe on the golden digest shared with tools/studio-photos/demo-image.mjs", async () => {
  const { pixels, width, height } = goldenImageInput()
  const png = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
  expect((await demoImage(png)).sha).toBe("46bef8ee14f50e0ef3ba9e76662a1f896e2cd532fc547a566b9ec06aa6825dde")
})

it("requires the demo base, snapshot, approval and originals, and refuses modes it cannot serve", () => {
  const parsed = parseDemoStoreArgs(["--manifest", "m.csv", ...demoArgs, "--confirm"])
  expect(parsed.demo).toEqual({ base, snapshot: "snap", approval: "a.csv", originals: "orig" })
  expect(parsed.rest).toEqual(["--manifest", "m.csv", "--confirm"])
  const without = (flag: string) => {
    const i = demoArgs.indexOf(flag)
    return [...demoArgs.slice(0, i), ...demoArgs.slice(i + 2)]
  }
  expect(() => parseDemoStoreArgs(without("--demo-base-url"))).toThrow("demo_base_url_invalid")
  expect(() => parseDemoStoreArgs(without("--demo-snapshot"))).toThrow("demo_snapshot_required")
  expect(() => parseDemoStoreArgs(without("--approval"))).toThrow("approval_required")
  expect(() => parseDemoStoreArgs(without("--originals"))).toThrow("originals_required")
  expect(() => parseDemoStoreArgs([...demoArgs.slice(2), "--demo-base-url", "http://demo.example.com/demo-api/images/"])).toThrow("demo_base_url_invalid")
  expect(() => parseDemoStoreArgs([...demoArgs.slice(2), "--demo-base-url", "https://demo.example.com/static/"])).toThrow("demo_base_url_invalid")
  expect(() => parseDemoStoreArgs(["--revert", ...demoArgs])).toThrow("revert_with_apply_studio_photos")
  expect(() => parseDemoStoreArgs(["--match-by-handle", ...demoArgs])).toThrow("argument_invalid")
  expect(parsePhotoOptions(["--manifest", "m", "--expect-database", "rf_preview", "--expect-handle", "a-b"]))
    .toMatchObject({ expectDatabase: "rf_preview", expectHandle: "a-b" })
  expect(() => parsePhotoOptions(["--manifest", "m", "--expect-database", "x;drop"])).toThrow("argument_invalid")
})

it("recovers only this script's raw arguments from medusa exec", () => {
  expect(demoStoreScriptArgs([], ["node", "medusa", "exec", "./src/scripts/apply-studio-photos-demo-store.ts", "--", "--confirm"])).toEqual(["--confirm"])
  expect(demoStoreScriptArgs(["--x"], ["node", "medusa", "exec", "./other.ts"])).toEqual(["--x"])
})

describe("database identity", () => {
  const facts = (name = "rf_preview", count = 462, handles = ["known-handle"]): DatabaseFacts => ({
    currentDatabase: async () => name,
    publishedCount: async () => count,
    isPublishedHandle: async (h) => handles.includes(h),
  })
  const expect_ = { expectDatabase: "rf_preview", expectHandle: "known-handle" }
  it("names the database and its published count, never a URL", async () => {
    const ok = await checkDatabaseIdentity(facts(), { confirm: true, ...expect_ }, { handle: true })
    expect(ok).toEqual({ reason: null, line: "database rf_preview: 462 published products, known-handle present" })
  })
  it("refuses another database, a missing handle, an empty catalog, an unreadable read and unnamed writes", async () => {
    expect((await checkDatabaseIdentity(facts("rapidfire_medusa"), { confirm: false, ...expect_ })).reason).toBe("database_mismatch")
    expect((await checkDatabaseIdentity(facts("rf_preview", 462, []), { confirm: false, ...expect_ })).reason).toBe("expected_handle_missing")
    expect((await checkDatabaseIdentity(facts("rf_preview", 0), { confirm: false, ...expect_ })).reason).toBe("catalog_empty")
    const broken = { ...facts(), currentDatabase: async () => { throw new Error("connect failed: secret") } }
    expect((await checkDatabaseIdentity(broken, { confirm: false, ...expect_ })).reason).toBe("database_identity_unreadable")
    expect((await checkDatabaseIdentity(facts(), { confirm: true })).reason).toBe("expect_database_required")
    expect((await checkDatabaseIdentity(facts(), { confirm: false, expectDatabase: "rf_preview" }, { handle: true })).reason)
      .toBe("expect_database_and_handle_required")
    // A dry run of the stock importer may still run without naming the database.
    expect((await checkDatabaseIdentity(facts(), { confirm: false })).reason).toBeNull()
  })
})

describe("demo image store switch", () => {
  let dir: string
  let snapshot: string
  let originals: string
  let products: PhotoProduct[]
  let writes: number
  const header = "file,source_sha256,products,status,reasons,master_webp_sha256,master_png_sha256"
  type Fixture = { handle: string; legacy: string; source: string; master: string; file: string; cutout: string; cutoutData: Buffer; originalFile: string }
  const made: Fixture[] = []

  async function make(handle: string, legacy: string, colour: number): Promise<Fixture> {
    const original = await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: colour, g: 90, b: 40 } } }).png().toBuffer()
    await fs.writeFile(path.join(originals, legacy), original)
    const pixels = Buffer.alloc(16 * 12 * 4)
    for (let y = 3; y < 9; y++) for (let x = 3; x < 13; x++) pixels.set([colour, 60, 200 - colour, 255], (y * 16 + x) * 4)
    const master = await sharp(pixels, { raw: { width: 16, height: 12, channels: 4 } }).webp({ lossless: true }).toBuffer()
    const source = sha(original)
    await fs.writeFile(path.join(dir, "assets", "approved", `${source}.cutout.webp`), master)
    const cut = await demoImage(master)
    await fs.writeFile(path.join(snapshot, "images", cut.name), cut.data)
    const orig = await demoImage(original)
    // The original's own demo encoding is in the snapshot too (the preview shows it today).
    await fs.writeFile(path.join(snapshot, "images", orig.name), orig.data)
    return { handle, legacy, source, master: sha(master), file: orig.name, cutout: cut.name, cutoutData: cut.data, originalFile: orig.name }
  }
  const approvalLine = (f: Fixture) => `${f.legacy},${f.source},${f.handle},auto_ok,,${f.master},${"c".repeat(64)}`
  const demoLine = (f: Fixture, over: Partial<Record<string, string>> = {}) => {
    const v = { file: f.file, source_sha256: f.source, products: f.handle, status: "auto_ok", reasons: "", master_webp_sha256: f.master,
      master_png_sha256: "c".repeat(64), legacy_file: f.legacy, demo_cutout_file: f.cutout, demo_cutout_master_sha256: f.master, ...over }
    return Object.values(v).join(",")
  }
  const writeDemo = (lines: string[]) => fs.writeFile(path.join(dir, "apply-demo-store.csv"),
    `${header},legacy_file,demo_cutout_file,demo_cutout_master_sha256\n${lines.join("\n")}\n`)

  beforeEach(async () => {
    const root = path.join(process.cwd(), "node_modules", ".cache", "photo-tests")
    await fs.mkdir(root, { recursive: true })
    dir = await fs.mkdtemp(path.join(root, "demo-store-"))
    snapshot = path.join(dir, "snapshot")
    originals = path.join(dir, "originals")
    await fs.mkdir(path.join(dir, "assets", "approved"), { recursive: true })
    await fs.mkdir(path.join(snapshot, "images"), { recursive: true })
    await fs.mkdir(originals, { recursive: true })
    made.length = 0
    made.push(await make("product-a", "legacy-a.webp", 200), await make("product-b", "legacy-b.webp", 40))
    await fs.writeFile(path.join(dir, "apply-rollout.csv"), `${header}\n${made.map(approvalLine).join("\n")}\n`)
    await writeDemo(made.map((f) => demoLine(f)))
    products = made.map((f, i) => ({
      id: `prod_${i}`, handle: f.handle, thumbnail: `${base}${f.file}`,
      images: [{ id: `img_${i}`, url: `${base}${f.file}`, metadata: { alt: "Jar" } }], metadata: {},
    }))
    writes = 0
  })
  afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

  const demo = () => ({ base, snapshot, approval: path.join(dir, "apply-rollout.csv"), originals })
  const options = (...extra: string[]) => parsePhotoOptions(["--manifest", path.join(dir, "apply-demo-store.csv"), "--include-needs-review",
    "--expect-database", "rf_preview", "--expect-handle", "product-a", ...extra])
  const log: string[] = []
  const runtime = (name = "rf_preview") => ({
    logger: { info: (l: string) => log.push(l), error: (l: string) => log.push(l) },
    withLock: <T>(job: () => Promise<T>) => job(),
    database: {
      currentDatabase: async () => name,
      publishedCount: async () => products.length,
      isPublishedHandle: async (h: string) => products.some((p) => p.handle === h),
    },
    services: {
      products: {
        isPublished: async () => true,
        listProducts: async (_: unknown, c: { skip: number }) => (c.skip ? [] : structuredClone(products)),
      },
      ledger: {
        getState: async (p: PhotoProduct) => structuredClone(products.find((x) => x.id === p.id)!.photoState ?? null),
        compareAndSet: async (snap: PhotoProduct, patch: object) => {
          const i = products.findIndex((x) => x.id === snap.id)
          if (!samePhotoSnapshot(snap, products[i])) return false
          products[i] = { ...products[i], ...structuredClone(patch) }
          writes++
          return true
        },
      },
      files: { createFiles: async () => { throw new Error("never uploads") }, deleteFiles: async () => {} },
    },
  })
  const unchanged = () => {
    expect(writes).toBe(0)
    made.forEach((f, i) => expect(products[i].thumbnail).toBe(`${base}${f.file}`))
  }

  it("points each product at its own master's cut-out, re-runs unchanged and reverts exactly", async () => {
    const dry = await runDemoStore(runtime(), demo(), options())
    expect(dry).toMatchObject({ would_apply: 2, applied: 0 })
    expect(writes).toBe(0)
    const counts = await runDemoStore(runtime(), demo(), options("--confirm"))
    expect(counts).toMatchObject({ applied: 2 })
    made.forEach((f, i) => {
      expect(products[i].thumbnail).toBe(`${base}${f.cutout}`)
      expect(products[i].images[0].url).toBe(`${base}${f.cutout}`)
      expect(products[i].metadata?.product_photo_dimensions).toEqual([{ url: `${base}${f.cutout}`, width: 16, height: 12 }])
    })
    expect(log).toContain("database rf_preview: 2 published products, product-a present")
    const again = await runDemoStore(runtime(), demo(), options("--confirm"))
    expect(again).toMatchObject({ applied: 0, unchanged: 2 })
    const reverted = await runPhotoSwitch(runtime().services, parsePhotoOptions(["--revert", "--confirm"]))
    expect(reverted.applied).toBe(2)
    made.forEach((f, i) => expect(products[i].thumbnail).toBe(`${base}${f.file}`))
  })

  it("refuses two rows whose demo cut-outs are swapped, before any write", async () => {
    const [a, b] = made
    await writeDemo([demoLine(a, { demo_cutout_file: b.cutout }), demoLine(b, { demo_cutout_file: a.cutout })])
    const verified = await verifyDemoStoreManifest(demo(), options())
    expect(verified.problems).toEqual([{ line: 2, reason: "demo_cutout_not_master_encoding" }, { line: 3, reason: "demo_cutout_not_master_encoding" }])
    expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
    unchanged()
    expect(log).toContain("demo_manifest_refused: nothing was changed")
  })

  it("refuses a mapping to a valid snapshot file that is not this master's encoding", async () => {
    const [a, b] = made
    // The original's demo file is in the snapshot and hashes to its name, but it is not the cut-out.
    await writeDemo([demoLine(a, { demo_cutout_file: a.originalFile }), demoLine(b)])
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 2, reason: "demo_cutout_not_master_encoding" }])
    // A valid file name the manifest never produced, present in the snapshot with matching bytes.
    const stray = await demoImage(await sharp({ create: { width: 5, height: 5, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).png().toBuffer())
    await fs.writeFile(path.join(snapshot, "images", stray.name), stray.data)
    await writeDemo([demoLine(a), demoLine(b, { demo_cutout_file: stray.name })])
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 3, reason: "demo_cutout_not_master_encoding" }])
    expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
    unchanged()
  })

  it("refuses a row whose catalog file, products, master or source were moved from another row", async () => {
    const [a, b] = made
    const cases: [string[], string][] = [
      // a's catalog file paired with b's approval, masters and cut-out: b's original does not encode to it.
      [[demoLine(b, { file: a.file }), demoLine(a, { file: b.file })], "file_not_original_encoding"],
      // products column rewritten to another handle.
      [[demoLine(a, { products: "product-b" }), demoLine(b)], "approval_mismatch"],
      // legacy file pointing at the other approval row.
      [[demoLine(a, { legacy_file: b.legacy }), demoLine(b, { legacy_file: a.legacy })], "approval_mismatch"],
      // master digests swapped together with the cut-out master.
      [[demoLine(a, { master_webp_sha256: b.master, demo_cutout_master_sha256: b.master }), demoLine(b)], "approval_mismatch"],
      // a row naming a file the approval does not hold.
      [[demoLine(a, { legacy_file: "never-approved.webp" }), demoLine(b)], "not_approved"],
    ]
    for (const [lines, reason] of cases) {
      await writeDemo(lines)
      const problems = (await verifyDemoStoreManifest(demo(), options())).problems
      expect(problems.map((p) => p.reason)).toContain(reason)
      expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
      unchanged()
    }
  })

  it("refuses a changed original, a changed master and snapshot bytes that differ or are missing", async () => {
    const [a, b] = made
    await fs.writeFile(path.join(originals, a.legacy), Buffer.from("changed"))
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 2, reason: "original_changed" }])
    await fs.rm(path.join(originals, a.legacy))
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 2, reason: "original_missing" }])
    await fs.rm(originals, { recursive: true })
    await fs.mkdir(originals)
    for (const f of made) await fs.writeFile(path.join(originals, f.legacy), await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: f === a ? 200 : 40, g: 90, b: 40 } } }).png().toBuffer())
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([])
    await fs.writeFile(path.join(snapshot, "images", b.cutout), Buffer.concat([b.cutoutData, Buffer.from([0])]))
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 3, reason: "demo_image_differs" }])
    await fs.rm(path.join(snapshot, "images", b.cutout))
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 3, reason: "demo_image_missing" }])
    await fs.writeFile(path.join(snapshot, "images", b.cutout), b.cutoutData)
    await fs.writeFile(path.join(dir, "assets", "approved", `${a.source}.cutout.webp`), Buffer.from("other master"))
    expect((await verifyDemoStoreManifest(demo(), options())).problems).toEqual([{ line: 2, reason: "master_digest_mismatch" }])
    expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
    unchanged()
  })

  it("refuses the wrong database or a missing known handle before reading the manifest", async () => {
    expect(await runDemoStore(runtime("rapidfire_medusa"), demo(), options("--confirm"))).toBeNull()
    expect(log).toContain("database_mismatch: nothing was changed")
    const noHandle = parsePhotoOptions(["--manifest", path.join(dir, "apply-demo-store.csv"), "--include-needs-review", "--expect-database", "rf_preview", "--confirm"])
    expect(await runDemoStore(runtime(), demo(), noHandle)).toBeNull()
    const absent = parsePhotoOptions(["--manifest", path.join(dir, "apply-demo-store.csv"), "--include-needs-review", "--expect-database", "rf_preview", "--expect-handle", "gone", "--confirm"])
    expect(await runDemoStore(runtime(), demo(), absent)).toBeNull()
    unchanged()
  })

  it("stops while reading when the catalog's demo URLs are on another host", async () => {
    products[1].images[0].url = `https://other.example.com/demo-api/images/${made[1].file}`
    await expect(runDemoStore(runtime(), demo(), options("--confirm"))).rejects.toThrow("demo_base_url_mismatch")
    expect(writes).toBe(0)
  })

  it("refuses a query string or a percent-encoded name, on another host or on the base, while reading", async () => {
    const name = made[1].file
    const variants = [
      `https://other.example.com/demo-api/images/${name}?v=1`,
      `${base}${name}?v=1`,
      `https://other.example.com/demo-api/images/${name.replace(".webp", "%2Ewebp")}`,
      `${base}%${name.charCodeAt(0).toString(16)}${name.slice(1)}`,
      `/demo-api/images/${name}`,
    ]
    for (const url of variants) {
      products[1].images[0].url = url
      await expect(runDemoStore(runtime(), demo(), options("--confirm"))).rejects.toThrow("demo_base_url_mismatch")
      expect(writes).toBe(0)
      products[1].images[0].url = `${base}${name}`
      products[1].thumbnail = url
      await expect(runDemoStore(runtime(), demo(), options("--confirm"))).rejects.toThrow("demo_base_url_mismatch")
      expect(writes).toBe(0)
      products[1].thumbnail = `${base}${name}`
    }
    // A URL that names no demo file is left alone, and the canonical URL passes.
    const candidates = new Set([name])
    expect(demoStoreUrlProblem("https://other.example.com/static/unrelated.webp?v=1", base, candidates)).toBeNull()
    expect(demoStoreUrlProblem(`${base}${name}`, base, candidates)).toBeNull()
  })

  it("never restores a File-provider upload left by apply-studio-photos.ts: apply, revert, then refuse", async () => {
    // A standard File-provider apply of the same masters, then its revert.
    let n = 0
    const fileStore = { createFiles: async () => ({ id: `file_${++n}`, url: `https://files.example.com/studio-${n}.webp` }), deleteFiles: async () => {} }
    const standard = { ...runtime().services, files: fileStore }
    expect((await runPhotoSwitch(standard, options("--confirm"))).applied).toBe(2)
    expect(products[0].thumbnail).toMatch(/^https:\/\/files\.example\.com\//)
    expect((await runPhotoSwitch(standard, parsePhotoOptions(["--revert", "--confirm"]))).applied).toBe(2)
    const before = writes
    const snapshotBefore = structuredClone(products)
    log.length = 0
    expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
    expect(writes).toBe(before)
    expect(products).toEqual(snapshotBefore)
    made.forEach((f, i) => expect(products[i].thumbnail).toBe(`${base}${f.file}`))
    expect(log).toContain("demo_records_refused upload_record_incompatible: 2 records")
    expect(log).toContain("demo_records_refused: nothing was changed")
    // A dry run is refused the same way, and so is an un-reverted File-provider apply.
    expect(await runDemoStore(runtime(), demo(), options())).toBeNull()
    expect((await runPhotoSwitch(standard, options("--confirm"))).applied).toBe(2)
    const applied = writes
    log.length = 0
    expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
    expect(writes).toBe(applied)
    expect(log).toContain("demo_records_refused active_record_incompatible: 4 records")
  })

  it("refuses a recorded upload of another master for an approved source before any write", async () => {
    const [a] = made
    products[0].photoState = { version: 2, active: { images: {}, thumbnail: null }, uploads: [
      { source_sha256: a.source, cutout_sha256: "d".repeat(64), cutout_url: `${base}${"d".repeat(64)}.webp`, file_id: "demo-store:x", width: 16, height: 12 },
    ] }
    log.length = 0
    expect(await runDemoStore(runtime(), demo(), options("--confirm"))).toBeNull()
    expect(writes).toBe(0)
    expect(log).toContain("demo_records_refused photo_recipe_changed: 1 records")
  })

  it("accepts for reuse only a master's own demo store record (backstop inside the switch)", async () => {
    const verified = await verifyDemoStoreManifest(demo(), options())
    const files = demoStoreFiles(demo(), verified.names)
    const [a] = made
    const own = { source_sha256: a.source, cutout_sha256: a.master, cutout_url: `${base}${a.cutout}`, file_id: `demo-store:${a.cutout}`, width: 16, height: 12 }
    expect(files.acceptsReuse!(own)).toBe(true)
    expect(files.acceptsReuse!({ ...own, cutout_url: "https://files.example.com/studio-1.webp", file_id: "file_1" })).toBe(false)
    expect(files.acceptsReuse!({ ...own, cutout_url: `https://other.example.com/demo-api/images/${a.cutout}` })).toBe(false)
    expect(files.acceptsReuse!({ ...own, file_id: "file_1" })).toBe(false)
  })

  it("uploads only to verified names and never deletes a demo image", async () => {
    const verified = await verifyDemoStoreManifest(demo(), options())
    const files = demoStoreFiles(demo(), verified.names)
    await expect(files.createFiles({ filename: "x", mimeType: "image/webp", content: Buffer.from("other").toString("base64"), access: "public" })).rejects.toThrow("demo_cutout_unknown")
    await expect(files.deleteFiles([`demo-store:${made[0].cutout}`])).resolves.toBeUndefined()
  })
})
