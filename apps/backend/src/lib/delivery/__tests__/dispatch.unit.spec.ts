import { existsSync } from "node:fs"
import { join } from "node:path"
import { POST as coreShipment } from "@medusajs/medusa/api/admin/orders/[id]/fulfillments/[fulfillment_id]/shipments/route"
import { dispatchOrder } from "../dispatch"
import { shipOrder } from "../../staff/order-actions"
import { createOrderShipmentWorkflow } from "@medusajs/core-flows"

jest.mock(
  "@medusajs/medusa/api/admin/orders/[id]/fulfillments/[fulfillment_id]/shipments/route",
  () => ({ POST: jest.fn() }),
)

jest.mock("@medusajs/core-flows", () => ({
  createOrderShipmentWorkflow: jest.fn(),
  createOrderFulfillmentWorkflow: jest.fn(),
  markOrderFulfillmentAsDeliveredWorkflow: jest.fn(),
}))
jest.mock("../../../modules/cashapp-payment/lib/fulfillment-guard", () => ({
  assertPaidForFulfillment: jest.fn(async () => undefined),
}))
jest.mock("../orders", () => ({
  orderDelivery: async () => ({
    id: "hold_a",
    cart_id: "cart_a",
    zip: "90001",
  }),
}))

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it.each([
  ["move-first", "staff"],
  ["ship-first", "staff"],
  ["move-first", "admin"],
  ["ship-first", "admin"],
])(
  "serializes window changes with shipment: %s via %s",
  async (first, source) => {
    const entered = deferred()
    const resume = deferred()
    const keys = new Map<string, Promise<unknown>>()
    const events: string[] = []
    let shipped = false
    let reads = 0
    const mutate = jest.fn(async () => {
      events.push("move")
      return null
    })
    const services = {
      delivery: { mutate },
      locking: {
        execute: async (key: string, job: () => Promise<unknown>) => {
          const previous = keys.get(key) ?? Promise.resolve()
          const result = previous.catch(() => undefined).then(job)
          keys.set(key, result)
          return result
        },
      },
      query: {
        graph: async () => {
          const snapshot = shipped
          reads++
          if (reads === 1) {
            entered.resolve()
            await resume.promise
          }
          return {
            data: [
              {
                id: "order_a",
                status: "pending",
                items: [],
                fulfillments: [
                  {
                    id: "ful_a",
                    shipped_at: snapshot ? "2026-10-16T12:00:00Z" : null,
                    items: [],
                    labels: [],
                  },
                ],
              },
            ],
          }
        },
      },
    }
    const container = {
      resolve: (key: string) => services[key as keyof typeof services],
    } as any
    const shipmentWorkflow = createOrderShipmentWorkflow as unknown as jest.Mock
    shipmentWorkflow.mockReturnValue({
      run: async () => {
        shipped = true
        events.push("ship")
      },
    })
    const move = () =>
      dispatchOrder(container, {
        order_id: "order_a",
        actor: "actor_a",
        action: "move",
        start: "2026-10-17T16:00:00Z",
      })
    const core = coreShipment as unknown as jest.Mock
    core.mockImplementation(async () => {
      await services.query.graph()
      shipped = true
      events.push("ship")
    })
    // Resolve the same handler Medusa serves: app override, otherwise core.
    const override = join(
      __dirname,
      "../../../api/admin/orders/[id]/fulfillments/[fulfillment_id]/shipments/route.ts",
    )
    const adminShip = existsSync(override)
      ? require(override).POST
      : coreShipment
    const ship = () =>
      source === "staff"
        ? shipOrder(container, "order_a", "actor_a")
        : adminShip(
            {
              scope: container,
              params: { id: "order_a", fulfillment_id: "ful_a" },
            },
            {},
          )
    const a = first === "move-first" ? move() : ship()
    await entered.promise
    const b = first === "move-first" ? ship() : move()
    // Give the second operation a chance to read if it uses a different lock.
    await new Promise((done) => setImmediate(done))
    resume.resolve()
    const results = await Promise.allSettled([a, b])
    if (first === "move-first") {
      expect(results.every((r) => r.status === "fulfilled")).toBe(true)
      expect(events).toEqual(["move", "ship"])
    } else {
      expect(results[1].status).toBe("rejected")
      expect(mutate).not.toHaveBeenCalled()
      expect(events).toEqual(["ship"])
    }
  },
)
