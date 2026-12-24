/**
 * @jest-environment jsdom
 */
// React #418 on the filled cart page: a host element whose children suspend on a late RSC row while it hydrates is
// replayed without rewinding the hydration cursor (scripts/react-dom-replay-patch.cjs). This hydrates server HTML with
// that exact race against the React DOM client Next bundles, with and without the build-time patch.
const fs = require("fs")
const path = require("path")
const { patchReplayHydration, CLIENT_BUILD, MARKER } = require("../scripts/react-dom-replay-patch.cjs")

const compiled = path.dirname(require.resolve("next/dist/compiled/react-dom/package.json"))
const clientFile = (name) => path.join(compiled, "cjs", name)

/** Evaluates a React DOM client build in this test's module registry (shared React, jsdom globals). */
function loadClient(source, requireFn = require) {
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function("module", "exports", "require", "process", source)(module, module.exports, requireFn, process)
  return module.exports
}

/**
 * The shipped browser builds (production and profiling) with the production React, React DOM shared module and
 * scheduler they run against in a real `next build`. Under jest NODE_ENV is "test", so the package entry points would
 * pick the development builds; this resolves the production files directly and keeps them in one private registry,
 * so React DOM and the elements, transitions and dispatcher come from the same production React.
 */
function productionModules() {
  const reactDir = path.dirname(require.resolve("next/dist/compiled/react/package.json"))
  const schedulerDir = path.dirname(require.resolve("next/dist/compiled/scheduler/package.json"))
  const files = {
    "next/dist/compiled/react": path.join(reactDir, "cjs", "react.production.js"),
    "next/dist/compiled/react-dom": path.join(compiled, "cjs", "react-dom.production.js"),
    "next/dist/compiled/scheduler": path.join(schedulerDir, "cjs", "scheduler.production.js"),
  }
  const cache = {}
  const requireFn = (id) => {
    if (!files[id]) throw new Error(`unexpected require of ${id} from a production React DOM build`)
    if (!cache[id]) cache[id] = loadClient(fs.readFileSync(files[id], "utf8"), requireFn)
    return cache[id]
  }
  return { React: requireFn("next/dist/compiled/react"), requireFn }
}

const SERVER_HTML =
  '<div class="rf-shell"><main>Cart</main><footer class="rf-site-footer"><input type="checkbox" class="rf-sunset-pause"><div class="rf-footer-links"><a href="/us/store">All products</a></div></footer></div>'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

async function hydrateWithLateRow(client, React = require("next/dist/compiled/react")) {
  const container = document.createElement("div")
  container.innerHTML = SERVER_HTML
  document.body.appendChild(container)
  const serverInput = container.querySelector("input")
  const serverFooter = container.querySelector("footer")

  const links = React.createElement(
    "div",
    { className: "rf-footer-links" },
    React.createElement("a", { href: "/us/store" }, "All products")
  )
  // The footer's second child is a row Flight deferred: a lazy over a chunk (a thenable carrying its status, as the
  // Flight client's chunks do) whose data arrives after hydration has started.
  const listeners = []
  const chunk = {
    status: "pending",
    value: undefined,
    then(resolve) {
      if (chunk.status === "fulfilled") resolve(chunk.value)
      else listeners.push(resolve)
    },
  }
  const deliver = (value) => {
    if (chunk.status === "fulfilled") return
    chunk.status = "fulfilled"
    chunk.value = value
    listeners.splice(0).forEach((listener) => listener(value))
  }
  const lateRow = {
    $$typeof: Symbol.for("react.lazy"),
    _payload: chunk,
    _init: (payload) => {
      if (payload.status === "fulfilled") return payload.value
      // The row's inline script runs right after React yields on the suspension, before it continues: React then
      // replays the suspended <footer> instead of unwinding (the window the browser hits under load).
      queueMicrotask(() => deliver(links))
      throw payload
    },
  }
  const App = () =>
    React.createElement(
      "div",
      { className: "rf-shell" },
      React.createElement("main", null, "Cart"),
      React.createElement(
        "footer",
        { className: "rf-site-footer" },
        React.createElement("input", { type: "checkbox", className: "rf-sunset-pause" }),
        lateRow
      )
    )

  const errors = []
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {})
  React.startTransition(() => {
    client.hydrateRoot(container, React.createElement(App), {
      onRecoverableError: (error) => errors.push(String(error && error.message)),
    })
  })
  for (let i = 0; i < 60; i++) await tick()
  consoleError.mockRestore()
  const result = {
    errors,
    keptInput: container.querySelector("input") === serverInput,
    keptFooter: container.querySelector("footer") === serverFooter,
    html: container.innerHTML,
  }
  container.remove()
  return result
}

describe("React DOM host replay during hydration", () => {
  const development = fs.readFileSync(clientFile("react-dom-client.development.js"), "utf8")

  it("reproduces the bug in the unpatched bundled client (a passing run only prompts a check, see docs/tech-debt.md 46)", async () => {
    const result = await hydrateWithLateRow(loadClient(development))
    expect(result.errors.some((message) => /Hydration failed/.test(message))).toBe(true)
    expect(result.keptInput).toBe(false)
  })

  it("hydrates the server footer in place once the late row arrives when patched", async () => {
    const result = await hydrateWithLateRow(loadClient(patchReplayHydration(development)))
    expect(result.errors).toEqual([])
    expect(result.keptFooter).toBe(true)
    expect(result.keptInput).toBe(true)
    expect(result.html).toBe(SERVER_HTML)
  })
})

// The builds `next build` ships. They report #418 as a minified error, which also proves the production code ran
// (the development client says "Hydration failed").
const MINIFIED_418 = /Minified React error #418/

describe.each(["react-dom-client.production.js", "react-dom-profiling.profiling.js"])(
  "React DOM host replay during hydration, shipped build %s",
  (name) => {
    const source = fs.readFileSync(clientFile(name), "utf8")

    it("reproduces the bug unpatched (a passing run only prompts a check, see docs/tech-debt.md 46)", async () => {
      const { React, requireFn } = productionModules()
      const result = await hydrateWithLateRow(loadClient(source, requireFn), React)
      expect(result.errors.some((message) => MINIFIED_418.test(message))).toBe(true)
      expect(result.keptFooter).toBe(false)
    })

    it("keeps the server footer and reports no error when patched", async () => {
      const { React, requireFn } = productionModules()
      const result = await hydrateWithLateRow(loadClient(patchReplayHydration(source), requireFn), React)
      expect(result.errors).toEqual([])
      expect(result.keptFooter).toBe(true)
      expect(result.keptInput).toBe(true)
      expect(result.html).toBe(SERVER_HTML)
    })
  }
)

describe("react-dom-replay-patch", () => {
  const builds = [
    "react-dom-client.development.js",
    "react-dom-client.production.js",
    "react-dom-profiling.development.js",
    "react-dom-profiling.profiling.js",
  ]

  it.each(builds)("patches %s exactly once and keeps it valid JavaScript", (name) => {
    const source = fs.readFileSync(clientFile(name), "utf8")
    const patched = patchReplayHydration(source)
    expect(patched.split(MARKER)).toHaveLength(2)
    expect(patchReplayHydration(patched)).toBe(patched)
    // eslint-disable-next-line no-new-func
    expect(() => new Function(patched)).not.toThrow()
  })

  it("fails loudly when the bundled React DOM no longer has the replay branch", () => {
    expect(() => patchReplayHydration("function replay(){ switch (tag) { default: } }")).toThrow(/react-dom-replay-patch/)
  })

  it("targets only the browser client builds", () => {
    expect(CLIENT_BUILD.test(clientFile("react-dom-client.production.js"))).toBe(true)
    expect(CLIENT_BUILD.test(clientFile("react-dom-client.development.js"))).toBe(true)
    expect(CLIENT_BUILD.test(clientFile("react-dom-server.node.production.js"))).toBe(false)
    expect(CLIENT_BUILD.test(clientFile("react-dom.production.js"))).toBe(false)
  })
})

describe("next.config.js", () => {
  it("applies the loader to the browser build", () => {
    const config = fs.readFileSync(path.join(__dirname, "..", "next.config.js"), "utf8")
    expect(config).toMatch(/react-dom-replay-loader\.cjs/)
  })
})
