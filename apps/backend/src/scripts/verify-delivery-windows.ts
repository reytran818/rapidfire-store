import assert from "node:assert/strict"
import type { ExecArgs } from "@medusajs/framework/types"
import { deliveryService } from "../lib/delivery/guard"
import {
  deliverySettingsSchema,
  generateWindows,
} from "../lib/delivery/windows"

// Local lane database only. Exercises real PostgreSQL locks without creating
// shoppers, orders, payment sessions or notifications. Run after a backup.
export default async function verifyDeliveryWindows({ container }: ExecArgs) {
  const database = new URL(
    process.env.DATABASE_URL ?? "postgres://invalid/invalid",
  ).pathname.slice(1)
  assert(
    process.env.NODE_ENV !== "production" && database.startsWith("rl_"),
    "Use a disposable lane database",
  )
  const service = deliveryService(container)
  assert.equal(
    (await service.listDeliveryHolds({}, { take: 1 })).length,
    0,
    "Use an empty delivery fixture database",
  )
  const [original] = await service.listDeliverySettings(
    { scope: "global" },
    { take: 1 },
  )
  assert(!(await service.settings()).enabled, "Delivery must start disabled")
  const cartIds = [
    "cart_delivery_verify_a",
    "cart_delivery_verify_b",
    "cart_delivery_verify_c",
  ]
  const now = new Date("2030-03-11T15:00:00Z")
  const settings = deliverySettingsSchema.parse({
    enabled: true,
    areas: [{ name: "Test area", zips: ["90001"] }],
    hours: { "1": { open: "09:00", close: "17:00" } },
    lead_minutes: 0,
    cutoff: "16:00",
    capacity: 1,
    days_ahead: 7,
  })
  try {
    await service.replaceSettings(settings, null)
    const windows = generateWindows(settings, "90001", now)
    assert(windows.length > 1)
    const race = await Promise.allSettled(
      cartIds.slice(0, 2).map((cart_id) =>
        service.mutate({
          action: "reserve",
          cart_id,
          zip: "90001",
          start: windows[0].start,
          now,
        }),
      ),
    )
    assert.equal(
      race.filter((r) => r.status === "fulfilled").length,
      1,
      "Exactly one cart wins the final place",
    )
    assert.equal(
      await service.occupancy(windows[0].start, windows[0].end, now),
      1,
    )
    const holds = await service.listDeliveryHolds(
      { cart_id: cartIds },
      { take: null },
    )
    const winner = holds[0].cart_id
    await service.mutate({ action: "release", cart_id: winner, now })
    await service.mutate({
      action: "reserve",
      cart_id: cartIds[2],
      zip: "90001",
      start: windows[0].start,
      now,
    })
    await service.mutate({
      action: "bind",
      cart_id: cartIds[2],
      zip: "90001",
      collection_id: "paycol_delivery_verify",
      now,
    })
    await service.replaceSettings(
      { ...settings, closed_dates: [windows[0].day] },
      null,
    )
    const paid = await service.mutate({
      action: "validate",
      cart_id: cartIds[2],
      zip: "90001",
      collection_id: "paycol_delivery_verify",
      money_moved: true,
      now: new Date(now.getTime() + 20 * 60_000),
    })
    assert(paid?.needs_attention, "Paid closure exception is durable")
    assert.equal(paid.start, windows[0].start)
    await service.mutate({
      action: "commit",
      cart_id: cartIds[2],
      order_id: "order_delivery_verify",
      now,
    })
    await service.replaceSettings(settings, null)
    await service.mutate({
      action: "move",
      cart_id: cartIds[2],
      order_id: "order_delivery_verify",
      zip: "90001",
      start: windows[1].start,
      now,
    })
    assert.equal(
      (await service.listDeliveryNotices({ order_id: "order_delivery_verify" }))
        .length,
      1,
    )
    await service.replaceSettings(
      {
        ...settings,
        hours: { "2": { open: "10:00", close: "12:00" } },
        closed_dates: [],
      },
      null,
    )
    const replaced = await service.settings()
    assert.deepEqual(
      Object.keys(replaced.hours),
      ["2"],
      "Settings replace JSON rather than merging removed days",
    )
    assert.deepEqual(replaced.closed_dates, [])
    console.log(
      "DELIVERY DATABASE GREEN: two-cart capacity race, release, paid snapshot, order link, move notice, settings replacement",
    )
  } finally {
    const notices = await service.listDeliveryNotices(
      { order_id: "order_delivery_verify" },
      { take: null },
    )
    if (notices.length)
      await service.deleteDeliveryNotices(notices.map((n) => n.id))
    const payments = await service.listDeliveryPayments(
      { cart_id: cartIds },
      { take: null },
    )
    if (payments.length)
      await service.deleteDeliveryPayments(payments.map((p) => p.id))
    const holds = await service.listDeliveryHolds(
      { cart_id: cartIds },
      { take: null },
    )
    if (holds.length) await service.deleteDeliveryHolds(holds.map((h) => h.id))
    if (original)
      await service.replaceSettings(original.data, original.updated_by)
    else {
      const rows = await service.listDeliverySettings(
        { scope: "global" },
        { take: null },
      )
      if (rows.length)
        await service.deleteDeliverySettings(rows.map((s) => s.id))
    }
  }
}
