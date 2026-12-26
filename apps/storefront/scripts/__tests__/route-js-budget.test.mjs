import assert from "node:assert/strict"
import { test } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { EXPECTED_ROUTES } from "../check-edge-routes-static.mjs"
import { collectDynamicFiles, collectManifestFiles, collectRouteFiles, checkBudgets, CATALOG_ROUTES, CHECKOUT_ROUTE, DEFERRED_IMPORTS, ENFORCED_ROUTES, measureRoutes, routeSources } from "../route-js-budget.mjs"

/** Writes each route's client reference manifest (Next's server/app/<route>_client-reference-manifest.js). */
function writeClientManifests(directory, routes, clientModules = () => ({})) {
  for (const route of routes) {
    const file = path.join(directory, "server/app", `${route}_client-reference-manifest.js`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(route)}]=${JSON.stringify({ clientModules: clientModules(route) })}`)
  }
}

/** Fixed high-entropy content makes the gzip boundary deterministic. */
function noise(size) {
  const bytes = Buffer.alloc(size)
  let seed = 42
  for (let index = 0; index < bytes.length; index++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    bytes[index] = seed & 255
  }
  return `/* ${bytes.toString("base64")} */`
}

test("counts hydration-triggered personal rails and their eager descendants on every reachable route", () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-hydration-budget-"))
  try {
    const sourceRoot = path.join(directory, "src")
    const origin = "modules/test/hydration-rails.tsx"
    for (const [index, route] of CATALOG_ROUTES.entries()) {
      const page = path.join(sourceRoot, "app", `${route}.tsx`)
      fs.mkdirSync(path.dirname(page), { recursive: true })
      fs.writeFileSync(page, index < 2 ? 'import "@modules/test/hydration-rails"' : "export default null")
    }
    fs.mkdirSync(path.dirname(path.join(sourceRoot, origin)), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, origin), 'import { useEffect } from "react"\nexport default function Rails() { useEffect(() => { import("./personal-rails-content") }, []); return null }')
    fs.writeFileSync(path.join(sourceRoot, "modules/test/personal-rails-content.tsx"), 'export default import("./nested-rail")')
    fs.writeFileSync(path.join(sourceRoot, "modules/test/nested-rail.tsx"), "export default null")
    for (const name of ["page", "personal", "nested"]) fs.writeFileSync(path.join(directory, `${name}.js`), `/* ${name} */`)
    const pages = Object.fromEntries(CATALOG_ROUTES.map((route) => [route, ["page.js"]]))
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages }))
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), "{}")
    const baseline = measureRoutes(directory, sourceRoot)
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify({
      [`${origin} -> ./personal-rails-content`]: { files: ["personal.js"] },
      "modules/test/personal-rails-content.tsx -> ./nested-rail": { files: ["nested.js", "personal.js"] },
    }))
    const rows = measureRoutes(directory, sourceRoot)
    assert.ok(rows[0].bytes > baseline[0].bytes)
    assert.equal(rows[1].bytes, rows[0].bytes)
    assert.deepEqual(rows.slice(2), baseline.slice(2))
    // A shared layout makes the hydration import and its descendants first-view code for every route.
    fs.writeFileSync(path.join(sourceRoot, "app/layout.tsx"), 'import "@modules/test/hydration-rails"')
    assert.ok(measureRoutes(directory, sourceRoot).every((row) => row.bytes === rows[0].bytes))
    fs.rmSync(path.join(directory, "nested.js"))
    assert.throws(() => measureRoutes(directory, sourceRoot), /nested.js/)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test("counts inherited layouts once, includes runtime, excludes CSS and async chunks", () => {
  const pages = {
    "/layout": ["runtime.js", "root.js", "font.css"],
    "/[countryCode]/(main)/layout": ["runtime.js", "shop.js"],
    "/[countryCode]/(main)/store/page": ["runtime.js", "store.js"],
    "/[countryCode]/(checkout)/layout": ["payment.js"],
  }
  assert.deepEqual(collectRouteFiles(pages, "/[countryCode]/(main)/store/page"), [
    "runtime.js", "root.js", "shop.js", "store.js",
  ])
})

test("excludes only the home viewport-triggered personal import, not another immediate caller", () => {
  const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url))
  const home = "modules/home/templates/personal-rails.tsx"
  const other = "modules/home/templates/personal-rails-content.tsx"
  const reachable = new Set([path.resolve(sourceRoot, home), path.resolve(sourceRoot, other)])
  assert.deepEqual(collectDynamicFiles({
    [`${home} -> ./personal-rails-content`]: { files: ["deferred.js"] },
    [`${other} -> ./personal-rails-content`]: { files: ["immediate.js"] },
  }, reachable, sourceRoot), ["immediate.js"])
})

test("fails over 150 decimal KB and accepts exactly the budget", () => {
  assert.equal(checkBudgets([{ route: "/store", bytes: 150000 }], 150000).length, 0)
  assert.deepEqual(checkBudgets([{ route: "/store", bytes: 150001 }], 150000), ["/store: 150001 > 150000 bytes"])
})

test("charges the Deals builder dynamic chunk to Deals at the standard cap", () => {
  const route = "/[countryCode]/(main)/deals/page"
  assert.ok(CATALOG_ROUTES.includes(route))
  assert.deepEqual(checkBudgets([{ route, bytes: 150001 }]), [`${route}: 150001 > 150000 bytes`])
  const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url))
  const card = "modules/deals/components/deal-card.tsx"
  assert.deepEqual(collectDynamicFiles({
    [`${card} -> ./deal-builder`]: { files: ["builder.js"] },
  }, new Set([path.resolve(sourceRoot, card)]), sourceRoot), ["builder.js"])
})

test("fails closed when a required route is absent", () => {
  assert.throws(() => collectRouteFiles({ "/layout": [] }, "/store/page"), /Missing route/)
})

test("the npm postbuild hook fails a real oversized fixture and accepts a small one", () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-budget-"))
  try {
    fs.mkdirSync(path.join(directory, "static/chunks"), { recursive: true })
    const pages = Object.fromEntries(ENFORCED_ROUTES.map((route) => [route, ["static/chunks/fixture.js"]]))
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages }))
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), "{}")
    writeClientManifests(directory, ENFORCED_ROUTES)
    // The postbuild hook also checks that every edge route is prerendered (check-edge-routes-static.mjs).
    fs.writeFileSync(
      path.join(directory, "prerender-manifest.json"),
      JSON.stringify({ routes: {}, dynamicRoutes: Object.fromEntries(EXPECTED_ROUTES.map((route) => [route, { fallback: null }])) })
    )
    // Fixed high-entropy content makes the gzip boundary deterministic.
    const bytes = Buffer.alloc(200000)
    let seed = 42
    for (let index = 0; index < bytes.length; index++) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      bytes[index] = seed & 255
    }
    const chunk = path.join(directory, "static/chunks/fixture.js")
    fs.writeFileSync(chunk, `/* ${bytes.toString("base64")} */`)
    const run = () => spawnSync("npm", ["run", "postbuild"], {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
      env: { ...process.env, NEXT_DIST_DIR: directory },
      encoding: "utf8",
    })
    const oversized = run()
    assert.equal(oversized.status, 1)
    assert.match(oversized.stderr, /CATALOG JS BUDGET RED/)
    fs.writeFileSync(chunk, "/* small fixture */")
    const small = run()
    assert.equal(small.status, 0)
    assert.match(small.stdout, /CATALOG JS BUDGET GREEN/)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

for (const [component, target] of [
  ["personal/deferred-rec-rail", "@modules/products/components/rec-rail"],
  ["reviews/deferred-report-button", "./report-button"],
  ["reviews/deferred-review-form", "./review-form"],
  ["monitoring/deferred-error-beacon", "./error-beacon"],
  ["new-immediate-component", "./implementation"],
]) {
  test(`counts oversized dynamic chunks for populated ${component} on first render`, () => {
    const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-dynamic-budget-"))
    try {
      const pages = Object.fromEntries(ENFORCED_ROUTES.map((route) => [route, ["page.js"]]))
      fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages }))
      fs.writeFileSync(path.join(directory, "page.js"), "/* page */")
      const bytes = Buffer.alloc(200000)
      let seed = 42
      for (let index = 0; index < bytes.length; index++) {
        seed ^= seed << 13
        seed ^= seed >>> 17
        seed ^= seed << 5
        bytes[index] = seed & 255
      }
      fs.writeFileSync(path.join(directory, "dynamic.js"), `/* ${bytes.toString("base64")} */`)
      fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify({
        [`src/modules/${component}.tsx -> ${target}`]: { files: ["page.js", "dynamic.js", "style.css"] },
      }))
      assert.ok(checkBudgets(measureRoutes(directory)).some((error) => error.startsWith(CATALOG_ROUTES[3])))
      writeClientManifests(directory, ENFORCED_ROUTES)
      const postbuild = spawnSync("npm", ["run", "postbuild"], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env: { ...process.env, NEXT_DIST_DIR: directory },
        encoding: "utf8",
      })
      assert.equal(postbuild.status, 1)
      assert.match(postbuild.stderr, /CATALOG JS BUDGET RED/)
      // A shared chunk is charged once even when multiple dynamic entries require it.
      const once = measureRoutes(directory)
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, "react-loadable-manifest.json")))
      manifest[`src/modules/${component}.tsx -> second implementation`] = { files: ["dynamic.js"] }
      fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify(manifest))
      assert.deepEqual(measureRoutes(directory), once)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
}

test("requires the dynamic manifest rather than silently skipping dynamic chunks", () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-missing-dynamic-"))
  try {
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages: {} }))
    assert.throws(() => measureRoutes(directory), /react-loadable-manifest/)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test("excludes unopened overlays but counts the same implementation from an immediate caller", () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-overlay-budget-"))
  try {
    const pages = Object.fromEntries(CATALOG_ROUTES.map((route) => [route, ["page.js"]]))
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages }))
    fs.writeFileSync(path.join(directory, "page.js"), "/* page */")
    fs.writeFileSync(path.join(directory, "overlay.js"), "/* overlay */")
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), "{}")
    const baseline = measureRoutes(directory)
    const manifest = {
      "lib/performance/overlay-loaders.ts -> @modules/layout/components/search/panel": { files: ["overlay.js"] },
    }
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify(manifest))
    assert.deepEqual(measureRoutes(directory), baseline)
    // New imports in the existing loader module also default to counted.
    manifest["lib/performance/overlay-loaders.ts -> new-immediate-component"] = { files: ["overlay.js"] }
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify(manifest))
    assert.ok(measureRoutes(directory).every((row, i) => row.bytes > baseline[i].bytes))
    delete manifest["lib/performance/overlay-loaders.ts -> new-immediate-component"]
    manifest["modules/new-immediate.tsx -> @modules/layout/components/search/panel"] = { files: ["overlay.js"] }
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify(manifest))
    assert.ok(measureRoutes(directory).every((row, i) => row.bytes > baseline[i].bytes))
    fs.rmSync(path.join(directory, "overlay.js"))
    assert.throws(() => measureRoutes(directory), /overlay.js/)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test("attributes dynamic chunks to the route import graph, including new immediate importers", () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-route-graph-"))
  try {
    const sourceRoot = path.join(directory, "src")
    for (const route of CATALOG_ROUTES) {
      const page = path.join(sourceRoot, "app", `${route}.tsx`)
      fs.mkdirSync(path.dirname(page), { recursive: true })
      fs.writeFileSync(page, route === CATALOG_ROUTES[0] ? 'import "@modules/initial"' : "export default null")
    }
    fs.mkdirSync(path.join(sourceRoot, "modules"), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, "modules/initial.tsx"), 'export default import("./implementation")')
    fs.writeFileSync(path.join(sourceRoot, "modules/implementation.tsx"), "export default null")
    fs.writeFileSync(path.join(directory, "page.js"), "/* page */")
    fs.writeFileSync(path.join(directory, "dynamic.js"), "/* initial implementation */")
    const pages = Object.fromEntries(CATALOG_ROUTES.map((route) => [route, ["page.js"]]))
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages }))
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify({
      "modules/initial.tsx -> ./implementation": { files: ["dynamic.js"] },
    }))
    const rows = measureRoutes(directory, sourceRoot)
    assert.ok(rows[0].bytes > rows[1].bytes)
    assert.ok(rows.slice(1).every((row) => row.bytes === rows[1].bytes))
    // Resolve the project's configured aliases rather than a fixed alias list.
    fs.writeFileSync(path.join(directory, "tsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: "./src", paths: { "@feature/*": ["modules/*"] } } }))
    fs.writeFileSync(path.join(sourceRoot, "app", `${CATALOG_ROUTES[0]}.tsx`), 'import "@feature/initial"')
    assert.deepEqual(measureRoutes(directory, sourceRoot), rows)
    // Moving the same boundary to a shared layout charges every descendant.
    fs.writeFileSync(path.join(sourceRoot, "app/layout.tsx"), 'import "@feature/initial"')
    assert.ok(measureRoutes(directory, sourceRoot).every((row) => row.bytes === rows[0].bytes))
    fs.writeFileSync(path.join(sourceRoot, "app/layout.tsx"), 'const boundary = require("@feature/initial")\nexport default boundary')
    assert.ok(measureRoutes(directory, sourceRoot).every((row) => row.bytes === rows[0].bytes))
    fs.rmSync(path.join(sourceRoot, "app", `${CATALOG_ROUTES[1]}.tsx`))
    assert.throws(() => measureRoutes(directory, sourceRoot), /Missing route source/)

  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test("accepted overage (OL7): a listed route may go up to its accepted limit, the others keep 150000", async () => {
  const { ACCEPTED_LIMITS } = await import("../route-js-budget.mjs")
  const product = CATALOG_ROUTES[3]
  assert.equal(checkBudgets([{ route: product, bytes: ACCEPTED_LIMITS[product] }]).length, 0)
  assert.equal(checkBudgets([{ route: product, bytes: ACCEPTED_LIMITS[product] + 1 }]).length, 1)
  assert.equal(checkBudgets([{ route: CATALOG_ROUTES[4], bytes: 150001 }]).length, 1)
})

test("counts the cards' quantity stepper for a populated initial cart (a restored bag mounts it at hydration)", () => {
  const src = fileURLToPath(new URL("../../src/", import.meta.url))
  const file = (relative) => path.join(src, relative)
  const stepper = file("modules/design/components/stepper.tsx")
  const cards = [file("modules/products/components/product-tile/index.tsx"), file("modules/products/components/rec-card/index.tsx")]
  // No exclusion may name the stepper: a returning shopper's saved quantities render it without any interaction.
  assert.deepEqual([...DEFERRED_IMPORTS].filter((pair) => /stepper/i.test(pair)), [])
  let cardRoutes = 0
  for (const route of CATALOG_ROUTES) {
    const reachable = routeSources(route)
    if (!cards.some((card) => reachable.has(card))) continue
    cardRoutes++
    assert.ok(reachable.has(stepper), `${route}: a card renders without its stepper counted`)
  }
  assert.ok(routeSources(CATALOG_ROUTES[0]).has(cards[0]), "home renders catalog cards immediately")
  assert.ok(!routeSources(CATALOG_ROUTES[0]).has(cards[1]), "home personal cards wait for their section to approach")
  assert.ok(routeSources(CATALOG_ROUTES[3]).has(cards[1]), "server-rendered product recommendations still count")
  assert.ok(cardRoutes >= 4)

  // A card that loads the stepper as its own chunk is still charged to every route that renders the card.
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-stepper-budget-"))
  try {
    const sourceRoot = path.join(directory, "src")
    for (const route of CATALOG_ROUTES) {
      const page = path.join(sourceRoot, "app", `${route}.tsx`)
      fs.mkdirSync(path.dirname(page), { recursive: true })
      fs.writeFileSync(page, 'import "@modules/products/components/card-stepper"')
    }
    const origin = "modules/products/components/card-stepper/index.tsx"
    fs.mkdirSync(path.dirname(path.join(sourceRoot, origin)), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, origin), 'export default import("@modules/design/components/stepper")')
    fs.mkdirSync(path.join(sourceRoot, "modules/design/components"), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, "modules/design/components/stepper.tsx"), "export default null")
    fs.writeFileSync(path.join(directory, "page.js"), "/* page */")
    fs.writeFileSync(path.join(directory, "stepper.js"), "/* stepper implementation */")
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages: Object.fromEntries(CATALOG_ROUTES.map((route) => [route, ["page.js"]])) }))
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), "{}")
    const empty = measureRoutes(directory, sourceRoot)
    fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), JSON.stringify({
      [`${origin} -> @modules/design/components/stepper`]: { files: ["stepper.js"] },
    }))
    assert.ok(measureRoutes(directory, sourceRoot).every((row, i) => row.bytes > empty[i].bytes))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test("catalog routes import the narrow cart writer modules, never the full writer list", () => {
  // Every server action a client module imports ships with it. lib/bag/actions lists every cart writer (checkout,
  // deals, rewards, transfer, referral), so a catalog route that imported it would carry all of those action stubs.
  const actions = fileURLToPath(new URL("../../src/lib/bag/actions.ts", import.meta.url))
  for (const route of CATALOG_ROUTES) assert.ok(!routeSources(route).has(actions), `${route} imports lib/bag/actions`)
})

test("no catalog route carries the parts of an open overlay", () => {
  // The product view is drawn by its page and by the sheet: what only the sheet needs comes with the sheet.
  for (const file of ["bar", "messages", "content", "sheet"]) {
    const part = fileURLToPath(new URL(`../../src/modules/common/components/overlay/${file}.tsx`, import.meta.url))
    assert.ok(fs.existsSync(part))
    for (const route of CATALOG_ROUTES) assert.ok(!routeSources(route).has(part), `${route} imports overlay/${file}`)
  }
})

test("enforces both brand routes at the 150000-byte target, with no reported-only bucket", async () => {
  const budget = await import("../route-js-budget.mjs")
  assert.equal(budget.REPORTED_ROUTES, undefined)
  for (const route of ["/[countryCode]/(main)/brands/page", "/[countryCode]/(main)/brands/[slug]/page"]) {
    assert.ok(CATALOG_ROUTES.includes(route))
    assert.equal(budget.ACCEPTED_LIMITS[route], undefined)
    assert.equal(checkBudgets([{ route, bytes: 150000 }]).length, 0)
    assert.equal(checkBudgets([{ route, bytes: 150001 }]).length, 1)
  }
})

test("holds the checkout to the 150000-byte target and leaves only its payment step out", () => {
  assert.ok(ENFORCED_ROUTES.includes(CHECKOUT_ROUTE) && !CATALOG_ROUTES.includes(CHECKOUT_ROUTE))
  assert.equal(checkBudgets([{ route: CHECKOUT_ROUTE, bytes: 150000 }]).length, 0)
  assert.equal(checkBudgets([{ route: CHECKOUT_ROUTE, bytes: 150001 }]).length, 1)
  const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url))
  const sources = routeSources(CHECKOUT_ROUTE)
  const left = [...DEFERRED_IMPORTS].filter((pair) => pair.startsWith("modules/checkout/"))
  assert.deepEqual(left, ["modules/checkout/components/payment-step/index.tsx -> ./payment"])
  // The screen, its codes, store credit and delivery windows are first-view code, also while a switch keeps them off.
  for (const part of ["one-screen", "discount-code", "store-credit", "delivery-window", "payment-step"]) {
    assert.ok(sources.has(path.resolve(sourceRoot, `modules/checkout/components/${part}/index.tsx`)), part)
  }
  assert.ok(!sources.has(path.resolve(sourceRoot, "modules/checkout/components/payment-step/payment.tsx")))
})

test("next.config keeps the payment step in one file, so the loader on every page names one", () => {
  const config = fs.readFileSync(new URL("../../next.config.js", import.meta.url), "utf8")
  const step = fs.readFileSync(new URL("../../src/modules/checkout/components/payment-step/index.tsx", import.meta.url), "utf8")
  const name = step.match(/webpackChunkName: "([^"]+)"/)?.[1]
  assert.ok(name && config.includes(`chunk.name !== "${name}"`))
})

test("next.config groups the framework code of every catalog route into one shared chunk", () => {
  const config = fs.readFileSync(new URL("../../next.config.js", import.meta.url), "utf8")
  const list = config.match(/catalogFramework = \{[\s\S]*?\]\.includes\(chunk\.name\)/)?.[0] ?? ""
  for (const route of CATALOG_ROUTES) assert.ok(list.includes(`"app${route}"`), `${route} missing from catalogFramework`)
})

const postbuildEnv = (directory) => spawnSync("npm", ["run", "postbuild"], {
  cwd: fileURLToPath(new URL("../../", import.meta.url)),
  env: { ...process.env, NEXT_DIST_DIR: directory },
  encoding: "utf8",
})

/** A fixture build where every enforced route's entry chunk references client module 7 and the manifests map it. */
function manifestFixture(directory) {
  fs.mkdirSync(path.join(directory, "static/chunks/app"), { recursive: true })
  const pages = Object.fromEntries(ENFORCED_ROUTES.map((route, i) => [route, [`static/chunks/app/page-${i}.js`]]))
  ENFORCED_ROUTES.forEach((_, i) => fs.writeFileSync(path.join(directory, `static/chunks/app/page-${i}.js`), "Promise.resolve().then(n.bind(n,7))"))
  fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify({ pages }))
  fs.writeFileSync(path.join(directory, "react-loadable-manifest.json"), "{}")
  fs.writeFileSync(
    path.join(directory, "prerender-manifest.json"),
    JSON.stringify({ routes: {}, dynamicRoutes: Object.fromEntries(EXPECTED_ROUTES.map((route) => [route, { fallback: null }])) })
  )
  fs.writeFileSync(path.join(directory, "static/chunks/small.js"), "/* small */")
  fs.writeFileSync(path.join(directory, "static/chunks/home-big.js"), noise(200000))
}

for (const [route, limit] of [
  ["/[countryCode]/(main)/store/page", 154000],
  ["/[countryCode]/(main)/categories/[...category]/page", 154000],
  ["/[countryCode]/(main)/products/[handle]/page", 160000],
  ["/[countryCode]/(main)/page", 152000],
  ["/[countryCode]/(main)/brands/[slug]/page", 150000],
  [CHECKOUT_ROUTE, 150000],
]) {
  test(`postbuild fails ${route} over ${limit} bytes on the complete measure, though the layout collector stays under`, () => {
    const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-complete-budget-"))
    try {
      manifestFixture(directory)
      // Every route maps module 7 to a small chunk, except this one, whose merged manifest names a home chunk.
      writeClientManifests(directory, ENFORCED_ROUTES, (r) => ({
        "/a.tsx": { id: 7, chunks: ["1", r === route ? "static/chunks/home-big.js" : "static/chunks/small.js"] },
      }))
      const collector = measureRoutes(directory, undefined, ENFORCED_ROUTES)
      assert.ok(collector.every((row) => row.bytes < 1000))
      const complete = measureRoutes(directory, undefined, ENFORCED_ROUTES, { complete: true })
      assert.deepEqual(checkBudgets(complete).map((error) => error.split(":")[0]), [route])
      assert.ok(complete.find((row) => row.route === route).bytes > limit)
      const red = postbuildEnv(directory)
      assert.equal(red.status, 1)
      assert.match(red.stderr, /CATALOG JS BUDGET RED/)
      assert.ok(red.stderr.includes(`${route}: `))
      writeClientManifests(directory, ENFORCED_ROUTES, () => ({ "/a.tsx": { id: 7, chunks: ["1", "static/chunks/small.js"] } }))
      const green = postbuildEnv(directory)
      assert.equal(green.status, 0, green.stderr)
      assert.match(green.stdout, /CATALOG JS BUDGET GREEN/)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
}

test("the complete measure fails closed without a route's client reference manifest", () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-missing-client-manifest-"))
  try {
    manifestFixture(directory)
    writeClientManifests(directory, CATALOG_ROUTES.slice(1))
    assert.throws(() => measureRoutes(directory, undefined, CATALOG_ROUTES, { complete: true }), /Missing client reference manifest/)
    assert.throws(() => collectManifestFiles(directory, CATALOG_ROUTES[0], []), /Missing client reference manifest/)
    assert.equal(postbuildEnv(directory).status, 1)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

for (const boundary of ["/[countryCode]/(main)/not-found", "/global-error"]) test(`the complete measure counts what ${boundary} references, not its own entry chunk`, () => {
  const directory = fs.mkdtempSync(path.join(process.env.LANE_OUT ?? os.tmpdir(), "js-boundary-budget-"))
  try {
    manifestFixture(directory)
    // Entry chunks reference nothing; the boundary references module 9.
    CATALOG_ROUTES.forEach((_, i) => fs.writeFileSync(path.join(directory, `static/chunks/app/page-${i}.js`), "/* page */"))
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, "app-build-manifest.json"), "utf8"))
    manifest.pages[boundary] = ["static/chunks/app/not-found-big.js"]
    fs.writeFileSync(path.join(directory, "app-build-manifest.json"), JSON.stringify(manifest))
    fs.writeFileSync(path.join(directory, "static/chunks/app/not-found-big.js"), `Promise.resolve().then(n.bind(n,9))${noise(200000)}`)
    writeClientManifests(directory, CATALOG_ROUTES, () => ({ "/link.tsx": { id: 9, chunks: ["1", "static/chunks/small.js"] } }))
    const small = measureRoutes(directory, undefined, CATALOG_ROUTES, { complete: true })
    // The boundary's own (large) entry chunk is not downloaded with the page, so it is not counted.
    assert.ok(small.every((row) => row.bytes < 1000))
    writeClientManifests(directory, CATALOG_ROUTES, () => ({ "/link.tsx": { id: 9, chunks: ["1", "static/chunks/home-big.js"] } }))
    const big = measureRoutes(directory, undefined, CATALOG_ROUTES, { complete: true })
    assert.ok(big.every((row) => row.bytes > 150000))
    assert.equal(checkBudgets(big).length, CATALOG_ROUTES.length)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
test("every exception names a file that is still there", () => {
  const gone = [...DEFERRED_IMPORTS].filter((pair) => !fs.existsSync(fileURLToPath(new URL(`../../src/${pair.split(" -> ")[0]}`, import.meta.url))))
  assert.deepEqual(gone, [])
})
