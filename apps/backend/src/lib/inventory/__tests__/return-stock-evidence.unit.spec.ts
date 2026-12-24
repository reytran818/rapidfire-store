import "../../../workflows/hooks/return-stock-evidence"
import { confirmReturnReceiveWorkflow } from "@medusajs/medusa/core-flows"
import { ContainerRegistrationKeys, createMedusaContainer, Modules } from "@medusajs/framework/utils"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

it.each([false, true])("records return inventory completion only after the installed stock step lands and compensates it: failure=%s", async (fail) => {
  const waiting = deferred()
  const resume = deferred()
  const confirmed = deferred()
  let metadata: Record<string, unknown> = {}
  let stocked = 17
  const scope = createMedusaContainer()
  const item = { id: "line", variant_id: "variant", variant: { manage_inventory: true, inventory_items: [
    { variant_id: "variant", inventory_item_id: "pool", required_quantity: 2, inventory: { location_levels: [{ location_id: "warehouse" }] } },
  ] } }
  const change = { id: "change", status: "requested", actions: [
    { action: "RECEIVE_RETURN_ITEM", details: { reference_id: "line", quantity: 1 } },
  ] }
  const order = { id: "order", version: 1, total: 0, items: [], payment_collections: [], summary: { pending_difference: 0 } }
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.REMOTE_QUERY]: async ({ entryPoint }: { entryPoint: string }) => {
      if (entryPoint === "return") return [{ id: "return", order_id: "order", location_id: "warehouse", items: [{ id: "return-item", item_id: "line", quantity: 1, received_quantity: 0, item }] }]
      if (entryPoint === "order_change") return [change]
      if (entryPoint === "orders" || entryPoint === "order") return [order]
      throw new Error(`Unexpected query ${entryPoint}`)
    },
    [ContainerRegistrationKeys.QUERY]: { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) },
    [Modules.ORDER]: {
      listReturns: async () => [],
      listReturnItems: async () => [],
      updateReturns: async (rows: unknown) => rows,
      updateReturnItems: async (rows: unknown) => rows,
      confirmOrderChange: async () => {
        confirmed.resolve()
        return [{ ...change, status: "confirmed" }]
      },
      undoLastChange: async () => undefined,
      updateOrderChanges: async (data: { metadata: Record<string, unknown> }) => {
        metadata = { ...metadata, ...data.metadata }
        return { id: "change", metadata }
      },
      previewOrderChange: async () => {
        if (fail) throw new Error("Synthetic later workflow failure")
        return order
      },
    },
    [Modules.LOCKING]: { execute: async (_keys: string[], fn: () => Promise<unknown>) => {
      waiting.resolve()
      await resume.promise
      return fn()
    } },
    [Modules.INVENTORY]: { adjustInventory: async (rows: Array<{ adjustment: number }>) => {
      stocked += Number(rows[0].adjustment)
      return [{ inventory_item_id: "pool", location_id: "warehouse", stocked_quantity: stocked }]
    } },
    [Modules.EVENT_BUS]: { emit: async () => undefined, releaseGroupedEvents: async () => undefined, clearGroupedEvents: async () => undefined },
    [ContainerRegistrationKeys.LOGGER]: { error: () => undefined, warn: () => undefined, info: () => undefined },
  }
  for (const [key, value] of Object.entries(services)) scope.register(key, { resolve: () => value })
  const run = confirmReturnReceiveWorkflow(scope).run({ input: { return_id: "return" }, throwOnError: false })
  await Promise.all([waiting.promise, confirmed.promise])
  expect(stocked).toBe(17)
  expect(metadata.inventory_receipt).toBeUndefined()
  resume.resolve()
  const result = await run
  expect(result.errors).toHaveLength(fail ? 1 : 0)
  expect(stocked).toBe(fail ? 17 : 19)
  if (fail) expect(metadata.inventory_receipt).toBeNull()
  else expect(metadata.inventory_receipt).toMatchObject({ levels: [{ inventory_item_id: "pool", location_id: "warehouse", stocked: 19, quantity: 2 }] })
}, 120_000)
