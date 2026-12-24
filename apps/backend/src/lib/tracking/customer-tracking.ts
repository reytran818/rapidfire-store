import { resolveTracking, safeHttpsUrl } from "./carriers"

// What a shipment's tracking looks like to the customer, derived from the shipment labels. Pure so it is tested
// without Medusa. The store order API does not return labels, but it does return `fulfillment.metadata`, so the
// result is stored there as `tracking: [{ number, url, carrier }]`.

export type LabelRow = { id: string; tracking_number: string; tracking_url: string; label_url: string }
export type TrackingEntry = { number: string | null; url: string; carrier: string | null }

export function buildCustomerTracking(
  labels: LabelRow[],
  metadata: Record<string, unknown> | null
): { labels: LabelRow[]; labelsChanged: boolean; metadata: Record<string, unknown>; metadataChanged: boolean; tracking: TrackingEntry[] } {
  let labelsChanged = false
  const nextLabels = labels.map((label) => {
    if (!label.tracking_number || safeHttpsUrl(label.tracking_url)) {
      return label
    }
    const url = resolveTracking({ trackingNumber: label.tracking_number }).url
    if (!url) {
      return label
    }
    labelsChanged = true
    return { ...label, tracking_url: url }
  })
  const tracking: TrackingEntry[] = []
  for (const label of nextLabels) {
    const resolved = resolveTracking({ trackingNumber: label.tracking_number, trackingUrl: label.tracking_url })
    if (resolved.url) {
      tracking.push({ number: resolved.number, url: resolved.url, carrier: resolved.carrierLabel })
    }
  }
  const current = metadata && Array.isArray(metadata.tracking) ? metadata.tracking : null
  const metadataChanged = JSON.stringify(current ?? []) !== JSON.stringify(tracking)
  return { labels: nextLabels, labelsChanged, metadata: { ...(metadata ?? {}), tracking }, metadataChanged, tracking }
}
