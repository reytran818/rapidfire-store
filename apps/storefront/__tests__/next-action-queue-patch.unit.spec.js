/**
 * @jest-environment jsdom
 */
// A shopper taps "Checkout" while the cart is still talking to the server. Next's router then lost the next server action,
// the cart queue waited for it for ever and the address step said "Loading..." until the page was reloaded
// (scripts/next-action-queue-patch.cjs). This runs the queue Next ships, with and without the build-time patch.
jest.mock("../check-env-variables", () => () => {}) // next.config.js runs it, and it ends the process without the shop's key
const fs = require("fs")
const path = require("path")
const { patchActionQueue, ACTION_QUEUE, MARKER } = require("../scripts/next-action-queue-patch.cjs")

const file = require.resolve("next/dist/client/components/app-router-instance")
const esm = file.replace(`${path.sep}dist${path.sep}`, `${path.sep}dist${path.sep}esm${path.sep}`)
const shipped = fs.readFileSync(file, "utf8")
const types = { ACTION_NAVIGATE: "navigate", ACTION_RESTORE: "restore", ACTION_SERVER_ACTION: "server-action", ACTION_REFRESH: "refresh" }

/** The queue from this source. Every call runs until the test ends it, and `ran` holds the order they were started in. */
function queueFrom(source) {
  const module = { exports: {} }
  const requireFn = (id) => {
    if (/router-reducer-types$/.test(id)) return types
    if (/is-thenable$/.test(id)) return { isThenable: (x) => typeof x?.then === "function" }
    if (id === "react") return { startTransition: (run) => run() }
    return new Proxy({}, { get: () => () => undefined })
  }
  // eslint-disable-next-line no-new-func
  new Function("module", "exports", "require", "process", source)(module, module.exports, requireFn, process)
  const queue = module.exports.createMutableActionQueue({}, null)
  const ran = [], end = {}
  queue.action = (state, payload) => {
    const name = payload.name ?? payload.type // the router itself refreshes the page when the queue is empty again
    ran.push(name)
    return new Promise((resolve) => (end[name] = () => resolve(state)))
  }
  const start = (type, name) => queue.dispatch({ type, name, origin: "" }, () => {})
  return { ran, end, act: (name) => start(types.ACTION_SERVER_ACTION, name), go: (name) => start(types.ACTION_NAVIGATE, name) }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The cart is being read, the shopper goes to checkout, the read ends and the cart's next call comes while the page loads. */
async function quickCheckout(source) {
  const q = queueFrom(source)
  q.act("credit")
  q.go("checkout")
  q.end.credit()
  await settle()
  q.act("settle read")
  await settle()
  expect(q.ran).toEqual(["credit", "checkout"]) // it waits for the page change
  q.end.checkout()
  await settle()
  return q
}

it("runs a cart call that was made while a page change was loading", async () => {
  const q = await quickCheckout(patchActionQueue(shipped))
  expect(q.ran).toEqual(["credit", "checkout", "settle read"])
  q.act("address")
  q.end["settle read"]()
  await settle()
  expect(q.ran.at(-1)).toBe("address")
})

it("keeps the order of the calls that were already waiting", async () => {
  const q = queueFrom(patchActionQueue(shipped))
  q.act("one")
  q.act("two")
  q.go("checkout")
  q.act("three")
  for (const name of ["checkout", "two", "three"]) {
    await settle()
    q.end[name]()
  }
  await settle()
  expect(q.ran).toEqual(["one", "checkout", "two", "three", "refresh"])
})

it("is still needed: the queue Next ships loses that call", async () => {
  const q = await quickCheckout(shipped)
  // When this fails after an upgrade, Next fixed it: remove the patch, its loader and the rule in next.config.js.
  expect(q.ran).toEqual(["credit", "checkout", "refresh"])
})

it("patches both builds Next ships, once, and refuses a queue it does not know", () => {
  for (const f of [file, esm]) {
    expect(ACTION_QUEUE.test(f)).toBe(true)
    const patched = patchActionQueue(fs.readFileSync(f, "utf8"))
    expect(patched.split(MARKER)).toHaveLength(2)
    expect(patchActionQueue(patched)).toBe(patched)
  }
  expect(() => patchActionQueue("newAction.next = null;")).toThrow("found 0 place(s)")
  // As Next 16 has it.
  expect(() => patchActionQueue("newAction.next = actionQueue.pending.next; if (actionQueue.last === actionQueue.pending) {}")).toThrow("95391")
})

it("is applied to the browser build", () => {
  const config = require("../next.config.js").webpack({ module: { rules: [] }, optimization: { splitChunks: { cacheGroups: {} } } }, { isServer: false, dev: false })
  const rule = config.module.rules.find((r) => r.test.source === ACTION_QUEUE.source)
  expect(require(rule.use[0].loader)(shipped)).toContain(MARKER)
})
