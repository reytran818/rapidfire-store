import test from "node:test"
import assert from "node:assert/strict"
import { groupNameOf, groupOf, grownRoutes, leakedMainChunks, manifestChunks, referencedIds, sharedClientReferences } from "../measure-route-groups.mjs"

test("groups routes by catalog budget, order, account and route group", () => {
  assert.equal(groupOf("/[countryCode]/(main)/brands/[slug]/page"), "catalog")
  assert.equal(groupOf("/[countryCode]/(main)/order/[id]/transfer/[token]/page"), "order")
  assert.equal(groupOf("/[countryCode]/(main)/account/(portal)/@dashboard/page"), "account")
  assert.equal(groupOf("/[countryCode]/(checkout)/checkout/page"), "checkout")
  assert.equal(groupOf("/[countryCode]/(bare)/unsubscribe/page"), "bare")
  assert.equal(groupOf("/[countryCode]/(main)/about/page"), "main")
})

test("reports every route that grew or is new, catalog routes included", () => {
  const before = { "/[countryCode]/(checkout)/checkout/page": 100, "/[countryCode]/(main)/page": 100, "/[countryCode]/(bare)/unsubscribe/page": 50 }
  const after = { "/[countryCode]/(checkout)/checkout/page": 101, "/[countryCode]/(main)/page": 200, "/[countryCode]/(bare)/unsubscribe/page": 49, "/[countryCode]/(main)/about/page": 1 }
  assert.deepEqual(grownRoutes(before, after), [
    { route: "/[countryCode]/(checkout)/checkout/page", before: 100, after: 101 },
    { route: "/[countryCode]/(main)/page", before: 100, after: 200 },
    { route: "/[countryCode]/(main)/about/page", before: null, after: 1 },
  ])
})

test("flags (main)-only chunks only on routes outside (main)", () => {
  const files = ["static/chunks/catalog-framework-1.js", "static/chunks/catalog-shell-2.js", "static/chunks/catalog-browse-3.js"]
  assert.deepEqual(leakedMainChunks("/[countryCode]/(checkout)/checkout/page", files), files.slice(1))
  assert.deepEqual(leakedMainChunks("/[countryCode]/(main)/store/page", files), [])
})

test("reads client references from an entry chunk and chunks from a merged manifest", () => {
  const entry = '(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[1],{9:(e,s,n)=>{Promise.resolve().then(n.bind(n,71802)),Promise.resolve().then(n.t.bind(n,15006,23))}}])'
  assert.deepEqual(referencedIds(entry), ["71802", "15006"])
  const manifest = 'globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/x/page"]={"clientModules":{"/a.tsx":{"id":71802,"chunks":["8297","static/chunks/catalog-shell-2.js","7467","static/chunks/app/%5BcountryCode%5D/(main)/page-4.js"]}}}'
  assert.deepEqual(manifestChunks(manifest).get("71802"), ["static/chunks/catalog-shell-2.js", "static/chunks/app/[countryCode]/(main)/page-4.js"])
})

test("matches Next's group names and finds references shared across route groups at the merged level", () => {
  assert.equal(groupNameOf("app/[countryCode]/(bare)/layout"), "app/[countryCode]")
  assert.equal(groupNameOf("app/[countryCode]/(main)/page"), "app/[countryCode]")
  assert.equal(groupNameOf("app/[countryCode]/(checkout)/checkout/page"), "app/[countryCode]/checkout")
  const pages = {
    "/layout": [], "/[countryCode]/(main)/layout": [], "/[countryCode]/(main)/page": [],
    "/[countryCode]/(bare)/layout": [], "/[countryCode]/(checkout)/checkout/page": [], "/[countryCode]/(main)/store/page": [],
  }
  const refs = {
    "/layout": ["1"], "/[countryCode]/(main)/layout": ["2", "3"], "/[countryCode]/(main)/page": ["5"],
    "/[countryCode]/(bare)/layout": ["4"], "/[countryCode]/(checkout)/checkout/page": ["2"], "/[countryCode]/(main)/store/page": ["4"],
  }
  // A page below the merged level (checkout page, store page) never collides: its own entry wins.
  assert.deepEqual(sharedClientReferences(pages, (route) => refs[route]), [])
  refs["/[countryCode]/(bare)/layout"].push("5")
  assert.deepEqual(sharedClientReferences(pages, (route) => refs[route]), ["5: /[countryCode]/(main)/page, /[countryCode]/(bare)/layout"])
})

test("flags a module an entry of every (main) page shares with the home page, not among those entries", () => {
  const pages = { "/[countryCode]/(main)/layout": [], "/[countryCode]/(main)/page": [], "/[countryCode]/(main)/not-found": [], "/[countryCode]/(main)/loading": [], "/[countryCode]/(main)/store/page": [] }
  const refs = { "/[countryCode]/(main)/layout": ["1"], "/[countryCode]/(main)/page": ["2"], "/[countryCode]/(main)/not-found": ["1"], "/[countryCode]/(main)/loading": ["1"], "/[countryCode]/(main)/store/page": ["2"] }
  // The layout and its not-found and loading boundaries render on every (main) page: sharing among them is harmless.
  assert.deepEqual(sharedClientReferences(pages, (route) => refs[route]), [])
  refs["/[countryCode]/(main)/page"].push("1")
  assert.deepEqual(sharedClientReferences(pages, (route) => refs[route]), ["1: /[countryCode]/(main)/layout, /[countryCode]/(main)/page, /[countryCode]/(main)/not-found, /[countryCode]/(main)/loading"])
  refs["/[countryCode]/(main)/page"].pop()
  // The store-loads-home-chunks case: the not-found boundary shares the home page's link.
  refs["/[countryCode]/(main)/not-found"].push("2")
  assert.deepEqual(sharedClientReferences(pages, (route) => refs[route]), ["2: /[countryCode]/(main)/page, /[countryCode]/(main)/not-found"])
})
