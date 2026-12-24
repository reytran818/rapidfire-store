import { GET } from "../route"
import { deliveryService } from "../../../../lib/delivery/guard"

jest.mock("../../../../lib/delivery/guard", () => ({ deliveryService: jest.fn() }))
jest.mock("../../../../lib/delivery/paid", () => ({ deliveryOrderPaid: () => false }))
jest.mock("../../../../modules/cashapp-payment/lib/fulfillment-guard", () => ({ loadPaidCheckTotals: async () => new Map() }))
const listDeliveryHolds = jest.fn()
beforeEach(() => (deliveryService as jest.Mock).mockReturnValue({ listDeliveryHolds }))
it.each([0, 99, 100, 101])("uses a lookahead and exposes only 100 rows for %i holds", async (count) => {
  listDeliveryHolds.mockResolvedValue(Array.from({ length: count }, (_, i) => ({ order_id: `order_${i}`, start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z" })))
  const graph = jest.fn(async (_input: { filters: { id: string[] } }) => ({ data: [] }))
  const json = jest.fn()
  await GET({ query: { day: "2026-01-01", offset: "20" }, scope: { resolve: () => ({ graph }) } } as never, { json } as never)
  expect(listDeliveryHolds).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ take: 101, skip: 20 }))
  expect(json.mock.calls[0][0]).toMatchObject({ next_offset: count > 100 ? 120 : null })
  expect(json.mock.calls[0][0].orders).toHaveLength(Math.min(count, 100))
  if (count) expect(graph.mock.calls[0][0].filters.id).toHaveLength(Math.min(count, 100))
})
