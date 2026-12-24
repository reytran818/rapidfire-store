import ActionButton from "@modules/design/components/action-button"
import SectionHeading from "@modules/design/components/section-heading"

/** Approved live-store Section A, 2026-12-03. Section B remains on hold. */
export default function WhyRapidFire() {
  return (
    <section
      aria-labelledby="why-rapid-fire-title"
      data-testid="why-rapid-fire"
      data-rf-accent="section"
      className="bg-band text-white"
    >
      <div className="content-container grid gap-8 py-8 desktop:grid-cols-2 desktop:py-12">
        <div className="min-w-0 space-y-4">
          <p className="font-ui text-xs font-medium uppercase tracking-label">Why Rapid Fire</p>
          <SectionHeading
            id="why-rapid-fire-title"
            title="The standard behind the menu."
            className="max-w-sm text-balance [&_h2]:text-section-title"
          />
        </div>
        <div className="min-w-0 max-w-prose space-y-6 text-prose">
          <p className="font-display text-title font-semibold tracking-tight">
            For over 10 years, we&apos;ve done one thing really well: finding incredible cannabis.
          </p>
          <p>
            With only organic growth and zero marketing spend to date, our selective curation has earned us a 90% customer retention rate in one of the toughest markets in the country.
          </p>
          <p>Now we&apos;re bringing that same legendary menu straight to your doorstep.</p>
          <p>
            Rapid Fire is a members-only club built by growers, curators, product testers, and unapologetic quality snobs. We partner with elite farms, including Cannabis Cup and Zalympix winners, but only the best batches make the menu.
          </p>
          <p>From cultivation to delivery, every process has been dialed in to ensure true farm-freshness.</p>
          <div className="space-y-3 border-t border-hairline pt-6">
            <p>Our goal is simple:</p>
            <p className="text-balance font-display text-title font-semibold tracking-tight">
              Premium cannabis. Fair prices. Zero compromises.
            </p>
          </div>
          <p>Welcome to Rapid Fire, your plug&apos;s worst nightmare.</p>
          <ActionButton href="/store">Shop now</ActionButton>
        </div>
      </div>
    </section>
  )
}
