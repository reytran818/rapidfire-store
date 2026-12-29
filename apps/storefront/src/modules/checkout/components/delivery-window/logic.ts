import type { DeliveryAvailability, DeliveryWindow } from "@lib/data/delivery"

/** Windows the shopper may pick right now (recovery mode narrows the list). */
export function pickableWindows(data: DeliveryAvailability): DeliveryWindow[] {
  if (data.payment_recovery && !data.payment_reselection) {
    return data.windows.filter(
      (window) =>
        window.start === data.selected?.start &&
        window.end === data.selected?.end
    )
  }
  return data.windows
}

/**
 * Keep the shopper's pick only while it is still offered; otherwise fall back
 * to the recorded window if offered, else nothing. A stale pick would show a
 * blank select while the button stays enabled for a closed window. A choice that was only the window
 * reserved `before` is no pick: it follows when another tab reserves another one.
 */
export function reconcileChoice(
  chosen: string,
  data: DeliveryAvailability,
  before?: DeliveryWindow | null
): string {
  const windows = pickableWindows(data)
  const followed = !!data.selected && chosen === before?.start
  if (chosen && !followed && windows.some((w) => w.start === chosen)) return chosen
  const recorded = data.selected?.start ?? ""
  return recorded && windows.some((w) => w.start === recorded) ? recorded : ""
}

/** Content identity of a server snapshot, so a re-render with equal data is a no-op. */
export function availabilityKey(data: DeliveryAvailability): string {
  return JSON.stringify([
    data.enabled,
    data.error ?? false,
    data.payment_recovery ?? false,
    data.payment_reselection ?? false,
    data.payment_renewal ?? false,
    data.message ?? null,
    data.selected ? [data.selected.start, data.selected.end, data.selected.expires_at ?? null] : null,
    data.windows.map((w) => [w.start, w.end]),
  ])
}
