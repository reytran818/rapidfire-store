import { listTestimonials } from "@lib/data/reviews"

/**
 * Home page testimonials: quotes staff chose and the customer agreed to show (the API returns only published ones
 * with consent confirmed). Nothing is rendered when there are none.
 */
export default async function Testimonials() {
  const items = await listTestimonials()
  if (!items.length) return null
  return (
    <section aria-labelledby="testimonials-heading" className="content-container mb-[var(--rf-section-mb)] mt-[var(--rf-section-mt)]" data-testid="testimonials">
      <h2 id="testimonials-heading" className="font-display text-display font-extrabold">
        What customers say
      </h2>
      <ul className="mt-5 grid gap-4 small:grid-cols-2 medium:grid-cols-3">
        {items.map((t) => (
          <li key={t.id} className="flex flex-col justify-between gap-3 rounded-tile bg-panel p-5">
            <blockquote className="text-prose">{t.quote}</blockquote>
            <p className="font-display text-micro font-medium uppercase tracking-[0.2em] text-fg-muted">{t.author_name}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
