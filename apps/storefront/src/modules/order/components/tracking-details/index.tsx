import { Heading, Text } from "@modules/common/components/ui"
import Divider from "@modules/common/components/divider"

// "Track your package": one link per tracking entry on the order's shipments. The entries come from the backend
// (`/store/orders/:id/tracking`, built from `fulfillment.metadata.tracking` which the shipment.created subscriber fills with
// a working carrier link), so this only renders them. Only https links are rendered.

export type TrackingEntry = { number?: string | null; url?: string | null; carrier?: string | null }

function safeUrl(raw?: string | null): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === "https:" ? url.toString() : null
  } catch {
    return null
  }
}

export function trackingEntries(tracking: TrackingEntry[] | undefined | null): Array<{ number: string | null; url: string; carrier: string | null }> {
  const seen = new Set<string>()
  const out: Array<{ number: string | null; url: string; carrier: string | null }> = []
  for (const entry of tracking ?? []) {
    const url = safeUrl(entry?.url)
    if (!url || seen.has(url)) continue
    seen.add(url)
    out.push({
      number: typeof entry.number === "string" ? entry.number.slice(0, 60) : null,
      url,
      carrier: typeof entry.carrier === "string" ? entry.carrier.slice(0, 20) : null,
    })
  }
  return out
}

const TrackingDetails = ({ tracking }: { tracking?: TrackingEntry[] }) => {
  const entries = trackingEntries(tracking)
  if (entries.length === 0) {
    return null
  }
  return (
    <div data-testid="tracking-details">
      <Heading level="h2" className="flex flex-row text-3xl-regular my-6">
        Tracking
      </Heading>
      <ul className="flex flex-col gap-y-3">
        {entries.map((entry) => (
          <li key={entry.url} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Text className="txt-medium text-ui-fg-subtle">
              {entry.carrier ? `${entry.carrier}: ` : ""}
              <span className="font-mono">{entry.number ?? "Package"}</span>
            </Text>
            <a
              href={entry.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center text-ui-fg-interactive underline"
              data-testid="tracking-link"
            >
              Track your package
              <span className="sr-only"> (opens the carrier site in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
      <Divider className="mt-8" />
    </div>
  )
}

export default TrackingDetails
