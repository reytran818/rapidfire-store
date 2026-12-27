import { HOME_HEADLINE } from "@lib/content/home-hero"

/** Full-width black strip with one short white line and a thin action-colour rule. */
export const BANNER_TEXT = HOME_HEADLINE

export default function BannerStrip() {
  return (
    <div role="region" aria-label="Announcement" data-testid="banner-strip" data-banner-strip>
      <div className="flex min-h-banner items-center justify-center bg-band px-gutter text-center text-banner font-medium uppercase tracking-[0.2em] text-strip-fg">
        {BANNER_TEXT}
      </div>
      <div aria-hidden className="h-[var(--rf-rule-h)] bg-action" />
    </div>
  )
}
