import buildRecommendations, { config } from "../../../jobs/build-recommendations"
import { rankAlsoBought } from "../also-bought"
import { getSnapshot, modulePersistence, primeSnapshotMemory, rebuildSnapshot, resetSnapshotMemory } from "../snapshot-store"
import { NOW, order, row, snapshotOf } from "./fixtures"

type Entity = Record<string, unknown[]>

function fakeContainer(data: Entity, options: { failPersistence?: boolean; testerCustomers?: string[]; testerOrders?: string[]; loyaltyAccounts?: unknown[]; failExclusions?: "customer" | "order" | "loyalty"; failAtSkip?: number; deleteReadRow?: "customer" | "order" | "loyalty"; deletedIndex?: number } = {}) {
  const exclusionRows = {
    customer: (options.testerCustomers ?? []).map((target_id, index) => ({ id: `row_${String(index).padStart(6, "0")}`, target_id })),
    order: (options.testerOrders ?? []).map((target_id, index) => ({ id: `row_${String(index).padStart(6, "0")}`, target_id })),
    loyalty: (options.loyaltyAccounts ?? []).map((row, index) => ({ ...(row as object), id: `row_${String(index).padStart(6, "0")}` })),
  }
  const calls = { customer: 0, order: 0, loyalty: 0 }
  const readExclusions = (source: keyof typeof exclusionRows, filter: { id?: { $gt: string } }, config: { skip?: number; take: number }) => {
    if (options.failExclusions === source && calls[source] * config.take >= (options.failAtSkip ?? 0)) throw new Error("exclusion lookup failed")
    const rows = exclusionRows[source]
    const result = rows.filter((row) => !filter.id || row.id > filter.id.$gt)
      .slice(config.skip ?? 0, (config.skip ?? 0) + config.take)
    if (++calls[source] === 1 && options.deleteReadRow === source) rows.splice(options.deletedIndex ?? 0, 1)
    return result
  }
  const stored: { built_at?: string; payload?: unknown } = {}
  const graph = jest.fn(async (args: { entity: string; pagination?: { skip?: number; take?: number } }) => {
    const rows = data[args.entity] ?? []
    const skip = args.pagination?.skip ?? 0
    const take = args.pagination?.take ?? rows.length
    return { data: rows.slice(skip, skip + take) }
  })
  const knex = { raw: jest.fn(async () => ({ rows: (data.order ?? []).map(order => ({ order_id: (order as { id: string }).id, total: 100 })) })) }
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const snapshots = {
    listRecommendationSnapshots: jest.fn(async () => stored.payload ? [stored] : []),
    writeSnapshot: jest.fn(async (snapshot: { built_at: string }) => {
      if (options.failPersistence) throw new Error("db down")
      stored.built_at = snapshot.built_at
      stored.payload = snapshot
    }),
  }
  const container = {
    resolve: (key: string) => {
      if (key === "query") return { graph }
      if (key === "logger") return logger
      if (key === "__pg_connection__") return knex
      if (key === "recommendations") return snapshots
      if (key === "loyalty") return {
        listLoyaltyAccounts: async (filter: { id?: { $gt: string } }, config: { skip?: number; take: number }) => readExclusions("loyalty", filter, config),
      }
      if (key === "staff") return {
        listStaffFlags: async (filter: { target_type: "customer" | "order"; id?: { $gt: string } }, config: { skip?: number; take: number }) => readExclusions(filter.target_type, filter, config),
      }
      throw new Error(`unexpected ${key}`)
    },
  }
  return { container, graph, logger, knex, stored, snapshots }
}

const catalog = [row("A", { legacyId: "la" }), row("B")]
const store: Entity = {
  store: [{ id: "store_1", default_sales_channel_id: "sc_1", supported_currencies: [{ currency_code: "usd", is_default: true }] }],
  region: [{ id: "reg_1", currency_code: "usd" }],
  product_category: [{ id: "cat_flower", metadata: { brands: [{ slug: "zatomic", name: "Zatomic" }] } }],
  product: catalog.map((r) => ({ ...r, variants: r.variants!.map((v) => ({ ...v, manage_inventory: false })) })),
  order: [
    order("1", { lines: ["A", "B"] }),
    order("2", { lines: ["A", "B"] }),
    order("3", { status: "canceled", paid: false, lines: ["A", "B"] }),
  ],
}

describe("build-recommendations job", () => {
  beforeEach(() => resetSnapshotMemory())

  it("runs every 30 minutes", () => {
    expect(config.schedule).toBe("*/30 * * * *")
    expect(config.name).toBe("build-recommendations")
  })

  it("builds with empty tester sources, stores through the module and logs counts only", async () => {
    const { container, logger, stored, knex } = fakeContainer(store)
    await buildRecommendations(container as never)
    expect(knex.raw).toHaveBeenCalledTimes(1)
    expect(knex.raw).toHaveBeenCalledWith(expect.stringContaining("original_order_total"), expect.any(Array))
    expect(stored.payload).toBeDefined()
    const snapshot = stored.payload as ReturnType<typeof snapshotOf>
    expect(Object.keys(snapshot.products).sort()).toEqual(["A", "B"])
    expect(snapshot.paid_order_count).toBe(2) // the cancelled-before-payment order is not counted
    expect(snapshot.co.A[0]).toMatchObject({ id: "B", count: 2 })
    const message = logger.info.mock.calls.map((c) => String(c[0])).join("\n")
    expect(message).toMatch(/2 products, 2 paid orders/)
    expect(message).not.toMatch(/cus_/)
  })

  it("excludes tester customers and directly flagged orders from popularity and co-purchase", async () => {
    const { container } = fakeContainer(store, { testerCustomers: ["cus_1"], testerOrders: ["2"] })
    const snapshot = await rebuildSnapshot(container as never)
    expect(snapshot.paid_order_count).toBe(0)
    expect(snapshot.co).toEqual({})
    expect(snapshot.popularity).toEqual({})
  })

  it("does not let a tester supply the second customer required for co-purchase", async () => {
    const { container } = fakeContainer(store, { testerOrders: ["2"] })
    const snapshot = await rebuildSnapshot(container as never)
    expect(snapshot.paid_order_count).toBe(1)
    expect(snapshot.co.A ?? []).toEqual([])
  })

  it("excludes an imported tester without staff flags from popularity and the second co-purchase buyer", async () => {
    const { container } = fakeContainer(store, {
      loyaltyAccounts: [{ customer_id: "cus_2", metadata: { legacy_internal: { is_tester: true } } }],
    })
    const snapshot = await rebuildSnapshot(container as never)
    expect(snapshot.paid_order_count).toBe(1)
    expect(snapshot.co).toEqual({})
    expect(snapshot.popularity).toEqual({})
  })

  it.each(["customer", "order"] as const)("excludes the %s tester beyond 5,000 flags from both aggregates", async (source) => {
    const ids = [...Array.from({ length: 5000 }, (_, index) => `unused_${index}`), source === "customer" ? "cus_2" : "2"]
    const { container } = fakeContainer(store, source === "customer" ? { testerCustomers: ids } : { testerOrders: ids })
    const snapshot = await rebuildSnapshot(container as never)
    expect(snapshot.paid_order_count).toBe(1)
    expect(snapshot.co).toEqual({})
    expect(snapshot.popularity).toEqual({})
  })

  it.each((["customer", "order", "loyalty"] as const).flatMap((source) => [0, 500, 999].map((deletedIndex) => ({ source, deletedIndex }))))("cannot use the unchanged $source tester as the second buyer after already-read row $deletedIndex is deleted", async ({ source, deletedIndex }) => {
    const ids = [...Array.from({ length: 1000 }, (_, index) => `unused_${index}`), source === "order" ? "2" : "cus_2"]
    const { container } = fakeContainer(store, {
      deleteReadRow: source,
      deletedIndex,
      testerCustomers: source === "customer" ? ids : [],
      testerOrders: source === "order" ? ids : [],
      loyaltyAccounts: source === "loyalty" ? ids.map((customer_id) => ({ customer_id, metadata: { legacy_internal: { is_tester: true } } })) : [],
    })
    const snapshot = await rebuildSnapshot(container as never)
    expect(snapshot.paid_order_count).toBe(1)
    expect(snapshot.co).toEqual({})
    expect(snapshot.popularity).toEqual({})
  })

  it.each((["customer", "order", "loyalty"] as const).flatMap((source) => [0, 5000].map((skip) => [source, skip] as const)))("never publishes after %s lookup failure at offset %i and retries", async (source, skip) => {
    resetSnapshotMemory()
    const options = {
      failExclusions: source,
      failAtSkip: skip,
      testerCustomers: Array.from({ length: 5000 }, (_, index) => `staff_${index}`),
      testerOrders: Array.from({ length: 5000 }, (_, index) => `order_${index}`),
      loyaltyAccounts: Array.from({ length: 5000 }, (_, index) => ({ customer_id: `imported_${index}`, metadata: { legacy_internal: { is_tester: true } } })),
    }
    const { container, snapshots, stored } = fakeContainer(store, options)
    const previous = snapshotOf([row("safe")])
    await snapshots.writeSnapshot(previous)
    snapshots.writeSnapshot.mockClear()
    primeSnapshotMemory(previous)
    await expect(rebuildSnapshot(container as never)).rejects.toThrow("exclusion lookup failed")
    expect(snapshots.writeSnapshot).not.toHaveBeenCalled()
    expect(stored.payload).toBe(previous)
    expect(await getSnapshot(container as never)).toBe(previous)
    delete (options as { failExclusions?: string }).failExclusions
    await expect(rebuildSnapshot(container as never)).resolves.toMatchObject({ paid_order_count: 2 })
    expect(snapshots.writeSnapshot).toHaveBeenCalledTimes(1)
  })

  it("rejects a cold request rather than publishing without imported exclusions", async () => {
    const { container, snapshots } = fakeContainer(store, { failExclusions: "loyalty" })
    await expect(getSnapshot(container as never)).rejects.toThrow("exclusion lookup failed")
    expect(snapshots.writeSnapshot).not.toHaveBeenCalled()
  })

  it("serves the previous snapshot while a failed background build leaves persistence unchanged", async () => {
    const { container, snapshots, logger } = fakeContainer(store, { failExclusions: "loyalty" })
    const previous = { ...snapshotOf([row("safe")]), built_at: "2000-01-01T00:00:00.000Z" }
    primeSnapshotMemory(previous, 0)
    expect(await getSnapshot(container as never)).toBe(previous)
    // Await the same background build so the failure and cleanup have completed.
    await expect(rebuildSnapshot(container as never)).rejects.toThrow("exclusion lookup failed")
    expect(await getSnapshot(container as never)).toBe(previous)
    expect(snapshots.writeSnapshot).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("background rebuild failed"))
  })

  it("logs an error instead of throwing when the build fails", async () => {
    const { container, logger } = fakeContainer(store)
    ;(container.resolve("query") as { graph: jest.Mock }).graph.mockRejectedValueOnce(new Error("boom"))
    await expect(buildRecommendations(container as never)).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("snapshot build failed"))
  })

  it("keeps working from memory when the table cannot be written", async () => {
    const { container, logger } = fakeContainer(store, { failPersistence: true })
    const snapshot = await rebuildSnapshot(container as never)
    expect(Object.keys(snapshot.products)).toHaveLength(2)
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("could not store snapshot"))
  })

  it("shares one build between concurrent callers", async () => {
    const { container, graph } = fakeContainer(store)
    const [a, b] = await Promise.all([rebuildSnapshot(container as never), rebuildSnapshot(container as never)])
    expect(a).toBe(b)
    const storeCalls = graph.mock.calls.filter((c) => c[0].entity === "store")
    expect(storeCalls).toHaveLength(1)
  })
})

describe("getSnapshot", () => {
  beforeEach(() => resetSnapshotMemory())

  it("serves the memory copy without touching the database", async () => {
    const { container, knex, graph } = fakeContainer(store)
    primeSnapshotMemory(snapshotOf([row("A")], [], []), Date.now())
    const snap = await getSnapshot(container as never)
    expect(snap.products.A).toBeDefined()
    expect(knex.raw).not.toHaveBeenCalled()
    expect(graph).not.toHaveBeenCalled()
  })

  it("adopts a newer stored snapshot published by the job, then answers from memory", async () => {
    const { container, graph } = fakeContainer(store)
    const newer = { ...snapshotOf([row("A"), row("Z")]), built_at: new Date(NOW + 60_000).toISOString() }
    const persistence = modulePersistence({
      listRecommendationSnapshots: async () => [{ built_at: newer.built_at, payload: newer }],
      writeSnapshot: async () => {},
    })
    primeSnapshotMemory(snapshotOf([row("A")]), 0)
    const snap = await getSnapshot(container as never, { persistence, now: () => NOW })
    expect(snap.products.Z).toBeDefined()
    expect(graph).not.toHaveBeenCalled()
  })

  it.each(["object", "json"])("rebuilds a version-one %s payload before serving purchase aggregates", async (encoding) => {
    const unverifiedStore = {
      ...store,
      order: store.order.map((value) => ({
        ...(value as object),
        payment_collections: [{ status: "completed", payments: [] }],
      })),
    }
    const { container, stored } = fakeContainer(unverifiedStore)
    const oldSnapshot = { ...snapshotOf(catalog, store.order as ReturnType<typeof order>[]), version: 1 }
    expect(oldSnapshot.co.A[0]).toMatchObject({ id: "B", count: 2 })
    stored.built_at = oldSnapshot.built_at
    stored.payload = encoding === "json" ? JSON.stringify(oldSnapshot) : oldSnapshot

    const snapshot = await getSnapshot(container as never, { now: () => NOW })

    expect(snapshot.paid_order_count).toBe(0)
    expect(snapshot.co).toEqual({})
    expect(snapshot.popularity).toEqual({})
    expect(rankAlsoBought(snapshot, "A", { limit: 1 })).toEqual([
      expect.objectContaining({ product: expect.objectContaining({ id: "B" }), basis: "similar" }),
    ])
    expect(stored.payload).toBe(snapshot)
    expect(await getSnapshot(container as never, { now: () => NOW })).toBe(snapshot)
  })

  it("rejects a cold version-one snapshot when rebuilding fails and rebuilds on retry", async () => {
    const options: { failExclusions?: "loyalty" } = { failExclusions: "loyalty" }
    const { container, stored } = fakeContainer(store, options)
    const oldSnapshot = { ...snapshotOf(catalog, store.order as ReturnType<typeof order>[]), version: 1 }
    stored.built_at = oldSnapshot.built_at
    stored.payload = oldSnapshot

    await expect(getSnapshot(container as never, { now: () => NOW })).rejects.toThrow("exclusion lookup failed")
    expect(stored.payload).toBe(oldSnapshot)

    delete options.failExclusions
    const snapshot = await getSnapshot(container as never, { now: () => NOW })
    expect(snapshot).not.toBe(oldSnapshot)
    expect(stored.payload).toBe(snapshot)
    expect(snapshot.co.A[0]).toMatchObject({ id: "B", count: 2 })
  })

  it("builds one on demand when nothing is in memory or stored", async () => {
    const { container, stored } = fakeContainer(store)
    const snap = await getSnapshot(container as never)
    expect(Object.keys(snap.products)).toHaveLength(2)
    expect(stored.payload).toBeDefined()
  })
})
