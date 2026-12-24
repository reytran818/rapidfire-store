import { BACK_IN_STOCK_TEMPLATE } from "../../../modules/email/templates"
import { config, fakeContainer, fakeNotificationModule } from "../../email/__tests__/fakes"
import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { stockConfirmToken } from "../../email/tokens"
import { loadProductStock } from "../../inventory/low-stock/run"
import { evaluateProductStock } from "../../inventory/low-stock/evaluate"
import { confirmStockAlert, defaultCatalogReads, notifyRestocked, requestStockAlert } from "../service"

jest.mock("../../inventory/low-stock/run", () => ({ loadProductStock: jest.fn() }))

const SECRET = "unit-test-secret-0123456789"
const NOW = Date.now()
const VARIANT = "variant_kit"

beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

const indexVariant = {
  variant_id: VARIANT,
  variant_sku: "kit",
  variant_title: "Bundle",
  denomination: "1",
  required_quantity: 1,
  product_id: "prod_kit",
  product_handle: "example-kit",
  product_title: "Example Kit",
  product_status: "published",
  product_threshold: null,
  variant_threshold: null,
  manage_inventory: true,
}

/** Stock of a two-component kit: component A has `a` units, component B has `b`. */
function stockOf(a: number, b: number) {
  const rows = evaluateProductStock(
    {
      items: [
        { inventory_item_id: "a", sku: "a", title: "a", stocked: a, reserved: 0, variants: [indexVariant] },
        { inventory_item_id: "b", sku: "b", title: "b", stocked: b, reserved: 0, variants: [indexVariant] },
      ],
    },
    "prod_kit"
  )
  return { items: rows, default_threshold: 5, location_id: "sloc_1" }
}

function world(initial: Array<{ id: string }>, defaultChannel: string | null = "sc_store") {
  let channels = initial
  const lifecycle = fakeLifecycleService()
  const notification = fakeNotificationModule()
  const w = fakeContainer({}, notification, { emailLifecycle: lifecycle.service })
  const baseGraph = (w.query as { graph: jest.Mock }).graph
  const graph = jest.fn(async (input: { entity: string; filters?: Record<string, unknown> }) => {
    if (input.entity === "store") return { data: [{ default_sales_channel_id: defaultChannel }] }
    if (input.entity === "product_variant") {
      return {
        data: [
          {
            id: VARIANT,
            title: "Bundle",
            product_id: "prod_kit",
            product: { id: "prod_kit", title: "Example Kit", handle: "example-kit", status: "published", sales_channels: channels },
          },
        ],
      }
    }
    return baseGraph(input as never)
  })
  ;(w.query as { graph: jest.Mock }).graph = graph
  return { container: w.container as never, cfg: config(), notification, stock: lifecycle.stock, setChannels: (next: Array<{ id: string }>) => { channels = next } }
}

async function liveRequest(w: ReturnType<typeof world>) {
  // Sold out at request time, so the request is accepted; then confirmed by its link.
  ;(loadProductStock as jest.Mock).mockResolvedValue(stockOf(0, 0))
  await requestStockAlert(w.container, { variantId: VARIANT, email: "buyer@example.com", customerId: null }, w.cfg, NOW)
  const row = [...w.stock.values()][0] as Record<string, any>
  await confirmStockAlert(w.container, stockConfirmToken(row.id, NOW, SECRET, NOW), NOW + 1000)
  w.notification.delivered.length = 0
}

const sent = (w: ReturnType<typeof world>) => w.notification.delivered.filter((m) => m.template === BACK_IN_STOCK_TEMPLATE)

describe("default catalog reads (finding 1)", () => {
  it("sellableSizes gives the minimum over every inventory item of a variant", async () => {
    ;(loadProductStock as jest.Mock).mockResolvedValue(stockOf(0, 100))
    const sizes = await defaultCatalogReads.sellableSizes(world([{ id: "sc_store" }]).container, "prod_kit")
    expect(sizes.get(VARIANT)).toBe(0)
  })

  it("a two-component kit with one empty component sends no email", async () => {
    const w = world([{ id: "sc_store" }])
    await liveRequest(w)
    ;(loadProductStock as jest.Mock).mockResolvedValue(stockOf(0, 100))
    const out = await notifyRestocked(w.container, w.cfg, Date.now())
    expect(out.sent).toBe(0)
    expect(sent(w)).toHaveLength(0)
  })

  it("the same kit with every component stocked does send one email", async () => {
    const w = world([{ id: "sc_store" }])
    await liveRequest(w)
    ;(loadProductStock as jest.Mock).mockResolvedValue(stockOf(4, 100))
    const out = await notifyRestocked(w.container, w.cfg, Date.now())
    expect(out.sent).toBe(1)
    expect(sent(w)).toHaveLength(1)
  })

  it("a published product that left the default sales channel gets no email", async () => {
    const w = world([{ id: "sc_store" }])
    await liveRequest(w)
    // De-listed since: still published, no longer in the store's channel.
    w.setChannels([{ id: "sc_other" }])
    ;(loadProductStock as jest.Mock).mockResolvedValue(stockOf(4, 100))
    const out = await notifyRestocked(w.container, w.cfg, Date.now())
    expect(out.sent).toBe(0)
    expect(out.held).toBe(1)
    expect(sent(w)).toHaveLength(0)
  })

  it("new requests for a de-listed product are refused as unavailable", async () => {
    const w = world([{ id: "sc_other" }])
    ;(loadProductStock as jest.Mock).mockResolvedValue(stockOf(0, 0))
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "buyer@example.com", customerId: null }, w.cfg, NOW)
    expect(out.outcome).toBe("unavailable")
  })

  it("fails closed when the store has no default sales channel", async () => {
    const w = world([{ id: "sc_store" }], null)
    const facts = await defaultCatalogReads.variantFacts(w.container, [VARIANT])
    expect(facts.size).toBe(0)
  })
})
