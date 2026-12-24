const { test } = require("node:test")
const assert = require("node:assert/strict")
const net = require("node:net")
const path = require("node:path")
const { artifacts } = require("./safety.cjs")

test("socket and fetch guards block before attempting a remote connection", async (context) => {
  const originalConnect = net.Socket.prototype.connect
  const originalFetch = globalThis.fetch
  const attempts = []
  net.Socket.prototype.connect = function (options) {
    attempts.push(options)
    return this
  }
  globalThis.fetch = async (url) => {
    attempts.push(url)
    return { ok: true }
  }
  context.after(() => {
    net.Socket.prototype.connect = originalConnect
    globalThis.fetch = originalFetch
  })
  require("./no-egress.cjs")
  const socket = new net.Socket()
  assert.throws(() => socket.connect({ host: "example.com", port: 443 }), /blocked/)
  assert.throws(() => socket.connect({ host: "127.0.0.1", port: 9000 }), /blocked/)
  await assert.rejects(fetch("https://example.com"), /blocked/)
  assert.deepEqual(attempts, [])
  socket.connect({ host: "127.0.0.1", port: 12030 })
  socket.connect({ host: "127.0.0.1", port: 5432 })
  await fetch("http://127.0.0.1:12031/us")
  assert.equal(attempts.length, 3)
})

test("Unix sockets must stay under the lane artifact directory", (context) => {
  const original = net.Socket.prototype.connect
  const originalFetch = globalThis.fetch
  net.Socket.prototype.connect = function () { return this }
  context.after(() => {
    net.Socket.prototype.connect = original
    globalThis.fetch = originalFetch
  })
  delete require.cache[require.resolve("./no-egress.cjs")]
  require("./no-egress.cjs")
  const socket = new net.Socket()
  assert.throws(() => socket.connect({ path: path.join(path.dirname(artifacts), "other-service.sock") }), /blocked/)
  assert.doesNotThrow(() => socket.connect({ path: path.join(artifacts, "browser.sock") }))
})
