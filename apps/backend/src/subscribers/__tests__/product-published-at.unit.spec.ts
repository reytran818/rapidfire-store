import { Modules } from "@medusajs/framework/utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import productPublishedAt, { config } from "../product-published-at"

type Product = { id: string; status: string; metadata: Record<string, unknown> | null }

// Fakes: the product module only READS; the date is written by one SQL statement that touches only the
// `published_at` key and only while that key still holds the value that was read (compare-and-set).
function fakeContainer(product: Product | undefined, casRows = 1) {
  const sql: Array<{ sql: string; bindings: unknown[] }> = []
  const emitted: unknown[] = []
  const productModule = {
    listProducts: jest.fn(async () => (product ? [product] : [])),
    updateProducts: jest.fn(),
  }
  const db = {
    raw: jest.fn(async (statement: string, bindings: unknown[] = []) => {
      sql.push({ sql: statement, bindings })
      return { rows: Array.from({ length: casRows }, () => ({ id: "prod_1" })) }
    }),
  }
  const bus = { emit: jest.fn(async (e: unknown) => void emitted.push(e)) }
  const map: Record<string, unknown> = {
    [Modules.PRODUCT]: productModule,
    [ContainerRegistrationKeys.PG_CONNECTION]: db,
    [Modules.EVENT_BUS]: bus,
  }
  return { container: { resolve: (key: string) => map[key] }, sql, emitted, productModule }
}

const run = (container: unknown, id = "prod_1") =>
  productPublishedAt({ event: { name: "product.updated", data: { id } }, container } as never)

describe("product-published-at subscriber", () => {
  it("listens to product creation and updates, so a product is stamped whenever it is published", () => {
    expect(config.event).toEqual(["product.created", "product.updated"])
  })

  it("stamps the first publish with one key-level statement, never a whole-metadata update", async () => {
    const { container, sql, productModule } = fakeContainer({ id: "prod_1", status: "published", metadata: { legacy_id: "abc" } })
    await run(container)
    expect(productModule.updateProducts).not.toHaveBeenCalled()
    expect(sql).toHaveLength(1)
    expect(sql[0].sql).toMatch(/jsonb_set\(/)
    expect(sql[0].sql).toMatch(/'\{published_at\}'/)
    expect(sql[0].sql).not.toMatch(/set metadata = \?/i)
    expect(sql[0].sql).not.toContain("?::jsonb")
    expect(Number.isFinite(Date.parse(String(sql[0].bindings[0])))).toBe(true)
    expect(sql[0].bindings).toContain("prod_1")
  })

  it("only writes while the key still holds the value that was read (compare-and-set)", async () => {
    const { container, sql } = fakeContainer({ id: "prod_1", status: "published", metadata: { published_at: "soon" } })
    await run(container)
    expect(sql[0].sql).toMatch(/is not distinct from/i)
    expect(sql[0].bindings).toContain("soon")
  })

  it("has exactly one placeholder per binding and no stray question mark (knex would read it as one)", async () => {
    const { container, sql } = fakeContainer({ id: "prod_1", status: "published", metadata: {} })
    await run(container)
    expect((sql[0].sql.match(/\?/g) ?? []).length).toBe(sql[0].bindings.length)
  })

  it("expects an empty key (null) when the product had no date", async () => {
    const { container, sql } = fakeContainer({ id: "prod_1", status: "published", metadata: null })
    await run(container)
    expect(sql[0].bindings).toContain(null)
  })

  it("never writes a pending-draft status check away: the statement requires the product to be published", async () => {
    const { container, sql } = fakeContainer({ id: "prod_1", status: "published", metadata: {} })
    await run(container)
    expect(sql[0].sql).toMatch(/status\s*=\s*'published'/)
  })

  it("tells the catalog caches about the new date after a successful write", async () => {
    const { container, emitted } = fakeContainer({ id: "prod_1", status: "published", metadata: {} })
    await run(container)
    expect(emitted).toEqual([{ name: "product.updated", data: { id: "prod_1" } }])
  })

  it("emits nothing and does not loop when a concurrent writer changed the key first (no row updated)", async () => {
    const { container, emitted, sql } = fakeContainer({ id: "prod_1", status: "published", metadata: {} }, 0)
    await run(container)
    expect(sql).toHaveLength(1)
    expect(emitted).toEqual([])
  })

  it("writes nothing when the product already has its publish date", async () => {
    const { container, sql, emitted } = fakeContainer({
      id: "prod_1",
      status: "published",
      metadata: { published_at: "2026-09-01T08:00:00.000Z" },
    })
    await run(container)
    expect(sql).toEqual([])
    expect(emitted).toEqual([])
  })

  it("writes nothing for a draft", async () => {
    const { container, sql } = fakeContainer({ id: "prod_1", status: "draft", metadata: null })
    await run(container)
    expect(sql).toEqual([])
  })

  it("does nothing when the product no longer exists", async () => {
    const { container, sql, productModule } = fakeContainer(undefined)
    await run(container)
    expect(productModule.listProducts).toHaveBeenCalled()
    expect(sql).toEqual([])
  })
})
