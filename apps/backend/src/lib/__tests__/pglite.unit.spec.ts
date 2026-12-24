import { spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { newPGlite, PGLITE_TIMEOUT_MS, writeTemplate } from "./pglite"

// A second process that watches `file` until `stop` exists and counts every time it saw the file at a size other than
// `size` (half written). It prints "ready" after its first successful look, then {seen, partial} as JSON when it stops.
const WATCHER = `
const fs = require("node:fs")
const [file, stop, size] = process.argv.slice(1)
const end = Date.now() + 60000
let seen = 0
let partial = 0
const look = () => {
  let n
  try { n = fs.statSync(file).size } catch { return false }
  seen++
  if (n !== Number(size)) partial++
  return true
}
while (!look() && Date.now() < end) {}
process.stdout.write("ready\\n")
while (!fs.existsSync(stop) && Date.now() < end) look()
process.stdout.write(JSON.stringify({ seen, partial }) + "\\n")
`

/** An extension whose setup throws: any boot with it fails, whatever the template holds. */
const brokenOptions = (refusal: Error) =>
  ({ extensions: { nope: { name: "nope", setup: async () => { throw refusal } } } }) as never

// Each test uses a private template file in its own folder, so these tests never touch the shared cache. Every
// test body that starts PGlite is boot work only, so its limit is PGLITE_TIMEOUT_MS for each PGlite start (initdb,
// restore or the no-options check of a template) it makes; the watcher test starts none and has its own limit.
describe("newPGlite template cache", () => {
  let root: string
  let good: string
  let dir: string

  // One valid template, dumped from a PGlite booted through the shared cache (a restore, not an initdb, once that cache
  // exists), copied into the tests that need a working cache. Only tests whose subject is a rebuild run initdb.
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "rf-pglite-cache-test-"))
    good = join(root, "good.tar")
    const pg = await newPGlite()
    try {
      writeFileSync(good, Buffer.from(await (await pg.dumpDataDir("none")).arrayBuffer()))
    } finally {
      await pg.close()
    }
  }, 2 * PGLITE_TIMEOUT_MS)
  afterAll(() => { rmSync(root, { recursive: true, force: true }) })
  beforeEach(() => { dir = mkdtempSync(join(root, "case-")) })

  it("rebuilds a corrupt cached template once, boots from the rebuilt one and keeps it for the next worker", async () => {
    const file = join(dir, "template.tar")
    writeFileSync(file, "not a tar archive")
    const pg = await newPGlite({}, { file })
    try {
      expect((await pg.query<{ x: number }>("select 1 as x")).rows).toEqual([{ x: 1 }])
    } finally {
      await pg.close()
    }
    expect(readFileSync(file).toString()).not.toBe("not a tar archive")
  }, 3 * PGLITE_TIMEOUT_MS)

  it("rebuilds a truncated cached template", async () => {
    const file = join(dir, "template.tar")
    const whole = readFileSync(good)
    writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
    const pg = await newPGlite({}, { file })
    await pg.close()
    expect(readFileSync(file).length).toBe(whole.length)
  }, 3 * PGLITE_TIMEOUT_MS)

  it("names the cache file when even the rebuilt template cannot start alone", async () => {
    const file = join(dir, "template.tar")
    writeFileSync(file, "not a tar archive")
    const build = jest.fn(async () => Buffer.from("still not a tar archive"))
    const error = await newPGlite({}, { file, build }).then(
      () => null,
      (e: unknown) => e as Error & { cause?: unknown }
    )
    expect(error?.message).toContain(file)
    expect(error?.cause).toBeDefined()
    expect(build).toHaveBeenCalledTimes(1)
  }, 3 * PGLITE_TIMEOUT_MS)

  it("a boot that fails because of the caller's options rethrows that error and leaves a good cache untouched", async () => {
    const file = join(dir, "template.tar")
    copyFileSync(good, file)
    const before = readFileSync(file)
    const refusal = new Error("extension refused")
    const build = jest.fn(async () => readFileSync(good))
    const error = await newPGlite(brokenOptions(refusal), { file, build }).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBe(refusal)
    expect(build).not.toHaveBeenCalled()
    expect(readFileSync(file).equals(before)).toBe(true)
  }, 2 * PGLITE_TIMEOUT_MS)

  it("with no cache yet, a boot that fails because of the caller's options keeps the new template and the original error", async () => {
    const file = join(dir, "template.tar")
    const refusal = new Error("extension refused")
    const error = await newPGlite(brokenOptions(refusal), { file, build: async () => readFileSync(good) }).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBe(refusal)
    expect(readFileSync(file).equals(readFileSync(good))).toBe(true)
  }, 2 * PGLITE_TIMEOUT_MS)

  it("removes partial template files left by a crash once they are old, and leaves a fresh one being written", async () => {
    const file = join(dir, "template.tar")
    copyFileSync(good, file)
    const old = `${file}.4242.1700000000000`
    const young = `${file}.4343.${Date.now()}`
    const unrelated = join(dir, "other.tar.1.2")
    for (const path of [old, young, unrelated]) writeFileSync(path, "partial")
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    utimesSync(old, twoHoursAgo, twoHoursAgo)
    utimesSync(unrelated, twoHoursAgo, twoHoursAgo)
    const pg = await newPGlite({}, { file })
    await pg.close()
    expect(existsSync(old)).toBe(false)
    expect(existsSync(young)).toBe(true)
    expect(existsSync(unrelated)).toBe(true)
  }, PGLITE_TIMEOUT_MS)

  it("two concurrent creators in one process both boot and leave a template", async () => {
    const file = join(dir, "template.tar")
    const [a, b] = await Promise.all([newPGlite({}, { file }), newPGlite({}, { file })])
    await Promise.all([a.close(), b.close()])
    expect(existsSync(file)).toBe(true)
  }, 4 * PGLITE_TIMEOUT_MS)

  it("another process watching the cache file never sees a half-written template", async () => {
    const file = join(dir, "template.tar")
    const stop = join(dir, "stop")
    const size = 16 * 1024 * 1024
    writeTemplate(file, Buffer.alloc(size, 0))
    const child = spawn(process.execPath, ["-e", WATCHER, file, stop, String(size)], { stdio: ["ignore", "pipe", "inherit"] })
    let out = ""
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", resolve)
    })
    exited.catch(() => undefined)
    const ready = new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString()
        if (out.startsWith("ready\n")) resolve()
      })
      exited.then((code) => reject(new Error(`watcher exited with code ${code} before it was ready`)), reject)
    })
    try {
      await ready
      // Each in-place write of 16 MB takes milliseconds; the watcher stats the file many times per millisecond.
      for (let i = 1; i <= 8; i++) writeTemplate(file, Buffer.alloc(size, i))
    } catch (error) {
      child.kill()
      await exited.catch(() => undefined)
      throw error
    } finally {
      writeFileSync(stop, "")
    }
    expect(await exited).toBe(0)
    const result = JSON.parse(out.slice("ready\n".length)) as { seen: number; partial: number }
    expect(result.seen).toBeGreaterThan(0)
    expect(result.partial).toBe(0)
  }, 60_000)
})
