import { MemoryRateLimitStore } from "../../rate-limit/memory-store"
import { admitCatalogRead, CATALOG_CARDS_BUDGET, CATALOG_SUMMARY_BUDGET } from "../admission"

// Review speed-catalog-pages finding 4: one global budget let a single visitor empty the route for everybody, the
// storefront's own static renders included. Each public address now has its own budget in front of the public one,
// and the storefront server's own (address-less) reads have a budget no public caller draws from.
const fromAddress = (ip: string) => ({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-real-ip": ip } })
const storefrontServer = { socket: { remoteAddress: "127.0.0.1" }, headers: {} }

it("stops one address at its own budget and leaves the storefront server's reads untouched", async () => {
  const store = new MemoryRateLimitStore()
  const now = 1_000_000
  let admitted = 0
  for (let i = 0; i < 200; i++) if (await admitCatalogRead(fromAddress("203.0.113.9"), "catalog-cards", CATALOG_CARDS_BUDGET, store, now)) admitted++
  expect(admitted).toBe(CATALOG_CARDS_BUDGET.perAddress)
  for (let i = 0; i < CATALOG_CARDS_BUDGET.server; i++) {
    expect(await admitCatalogRead(storefrontServer, "catalog-cards", CATALOG_CARDS_BUDGET, store, now)).toBe(true)
  }
  expect(await admitCatalogRead(storefrontServer, "catalog-cards", CATALOG_CARDS_BUDGET, store, now)).toBe(false)
})

it("shares the public budget between addresses, never the server's", async () => {
  const store = new MemoryRateLimitStore()
  const now = 1_000_000
  let admitted = 0
  for (let a = 0; a < 20; a++) {
    for (let i = 0; i < CATALOG_CARDS_BUDGET.perAddress; i++) {
      if (await admitCatalogRead(fromAddress(`198.51.100.${a + 1}`), "catalog-cards", CATALOG_CARDS_BUDGET, store, now)) admitted++
    }
  }
  expect(admitted).toBe(CATALOG_CARDS_BUDGET.public)
  expect(await admitCatalogRead(storefrontServer, "catalog-cards", CATALOG_CARDS_BUDGET, store, now)).toBe(true)
  // A public peer cannot claim to be the storefront: its forwarded headers are not believed.
  const forged = { socket: { remoteAddress: "203.0.113.50" }, headers: { "x-real-ip": "10.0.0.1" } }
  expect(await admitCatalogRead(forged, "catalog-cards", CATALOG_CARDS_BUDGET, store, now)).toBe(false)
})

it("fails open when the store cannot be read", async () => {
  const broken = { take: jest.fn().mockRejectedValue(new Error("redis down")) }
  expect(await admitCatalogRead(fromAddress("203.0.113.9"), "catalog-cards", CATALOG_CARDS_BUDGET, broken)).toBe(true)
})

// Review speed-catalog-pages-fix1 finding 3: on the hosted preview the storefront calls from public egress addresses,
// so its own static rebuilds count per address. One address must carry overlapping cold rebuilds of every listing.
// Cards: whole catalog ceil(462 / 150) = 4 pages; 6 categories, the largest 183 products, at most ceil(183 / 150) = 2
// pages each = 12; brand pages reuse the whole-catalog read (same data-cache key) = 0. One cold sweep <= 16 reads.
// Summary: store, home, brand directory and 6 category heroes <= 9 reads. Several function instances can rebuild at
// once on a cold data cache (no cross-instance dedupe): budget 4 overlapping sweeps on a catalog twice today's size.
it("lets one address carry four overlapping cold rebuilds of a catalog twice today's size", () => {
  const cardSweep = Math.ceil((2 * 462) / 150) + 6 * Math.ceil((2 * 183) / 150)
  expect(CATALOG_CARDS_BUDGET.perAddress).toBeGreaterThanOrEqual(4 * cardSweep)
  expect(CATALOG_SUMMARY_BUDGET.perAddress).toBeGreaterThanOrEqual(4 * 9)
  // Abuse stays bounded: every public address together still shares the public budget (the global one before the split).
  expect(CATALOG_CARDS_BUDGET.perAddress).toBeLessThanOrEqual(CATALOG_CARDS_BUDGET.public / 2)
  expect(CATALOG_SUMMARY_BUDGET.perAddress).toBeLessThanOrEqual(CATALOG_SUMMARY_BUDGET.public / 2)
})
