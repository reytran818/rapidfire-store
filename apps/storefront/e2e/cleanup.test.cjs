const { test } = require("node:test")
const assert = require("node:assert/strict")
const { createdIds, restoreAll, closeAndCleanup } = require("./cleanup.cjs")

test("cleanup removes only new IDs and refuses an incomplete baseline", () => {
  assert.deepEqual(createdIds(["catalog", "staff"], ["catalog", "cart", "staff"]), ["cart"])
  assert.throws(() => createdIds(undefined, ["catalog"]))
  assert.throws(() => createdIds([undefined], ["cart"]))
  assert.throws(() => createdIds([], [""]))
})

test("every settings restore and data cleanup runs after an API restoration failure", async () => {
  const attempts = []
  await assert.rejects(restoreAll([
    async () => {
      attempts.push("deals")
      throw new Error("fixture failure")
    },
    async () => { attempts.push("rewards") },
  ], async () => { attempts.push("data") }), /settings restoration failed/)
  assert.deepEqual(attempts, ["rewards", "deals", "data"])
})

test("a crashed page still runs database cleanup", async () => {
  let cleaned = false
  await assert.rejects(closeAndCleanup(
    async () => { throw new Error("page crashed") },
    async () => { cleaned = true }
  ), /page crashed/)
  assert.equal(cleaned, true)
})

test("data cleanup failure cannot be reported as success", async () => {
  await assert.rejects(restoreAll([], async () => { throw new Error("rows remain") }), /rows remain/)
})
