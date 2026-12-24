import {
  deliveryPaymentRecovery,
  deliveryService,
  type DeliveryScope,
} from "./guard"
import { areaFor, generateWindows, normalizeZip, windowLabel } from "./windows"
import type { DeliveryHoldRow } from "../../modules/delivery/service"

export function publicHold(
  hold: DeliveryHoldRow | null,
  includeReleased = false,
) {
  return hold && (includeReleased || !hold.released_at)
    ? {
        start: hold.start,
        end: hold.end,
        day: hold.day,
        label: windowLabel(hold.start, hold.end),
        expires_at: hold.expires_at,
        eta: hold.eta,
      }
    : null
}
export async function availableWindows(
  scope: DeliveryScope,
  zip: string,
  cartId?: string,
  now = new Date(),
) {
  const service = deliveryService(scope)
  const settings = await service.settings()
  const recovery = cartId
    ? await deliveryPaymentRecovery(scope, cartId)
    : { eligible: false, binding: null }
  const binding =
    recovery.eligible && recovery.binding?.enabled ? recovery.binding : null
  const recorded = binding
    ? {
        start: binding.start,
        end: binding.end,
        day: binding.day,
        label: windowLabel(binding.start, binding.end),
        expires_at: null,
        eta: null,
      }
    : null
  if (!settings.enabled)
    return {
      enabled: false,
      windows: [],
      selected: recorded,
      message: null,
      payment_recovery: recovery.eligible,
      payment_reselection: "reselection" in recovery && recovery.reselection,
      payment_renewal: "renewal" in recovery && recovery.renewal,
    }
  const area = areaFor(settings, normalizeZip(zip))
  const hold = cartId ? await service.hold(cartId) : null
  if (!area)
    return {
      enabled: true,
      windows: [],
      selected: recorded,
      payment_recovery: recovery.eligible,
      payment_reselection: "reselection" in recovery && recovery.reselection,
      payment_renewal: "renewal" in recovery && recovery.renewal,
      message:
        settings.outside_message ||
        "This ZIP code is outside the delivery area.",
    }
  const candidates = generateWindows(settings, zip, now)
  const rows = candidates.length
    ? await service.listDeliveryHolds(
        {
          released_at: null,
          start: { $lt: candidates[candidates.length - 1].end },
          end: { $gt: candidates[0].start },
        },
        { take: null },
      )
    : []
  const active = rows.filter(
    (h) => h.order_id || !h.expires_at || new Date(h.expires_at) > now,
  )
  const windows = candidates.filter(
    (w) =>
      active.filter(
        (h) => h.cart_id !== cartId && h.start < w.end && h.end > w.start,
      ).length < settings.capacity,
  )
  const selected =
    recorded ??
    (hold &&
    (!hold.expires_at || new Date(hold.expires_at) > now) &&
    windows.some((w) => w.start === hold.start && w.end === hold.end)
      ? publicHold(hold)
      : null)
  return {
    enabled: true,
    area: area.name,
    windows,
    selected,
    payment_recovery: recovery.eligible,
    payment_reselection: "reselection" in recovery && recovery.reselection,
    payment_renewal: "renewal" in recovery && recovery.renewal,
    message: windows.length
      ? null
      : "No delivery windows are currently available. Contact the store for help or check again later.",
  }
}
