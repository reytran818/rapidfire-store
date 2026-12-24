import Logo from "@modules/layout/components/logo"
import { getCatalogMeta } from "@lib/data/catalog"
import { STRAIN_TYPES } from "@lib/util/strain"
import LocalizedClientLink from "@modules/common/components/localized-client-link/shell"
import { getPublicAffiliateConfig } from "@lib/data/affiliate-config"
import { getTrackingConfig, showsPrivacyChoice } from "@lib/tracking/config"
import PrivacyChoices from "@modules/tracking/privacy-choices"
import { LEGAL_PAGES } from "@lib/content/legal"
import { parseContact } from "@lib/content/contact"
import FooterSunset from "@modules/layout/components/footer-sunset"

// The legal page list lives with its content; re-exported for the Shop menu.
export { LEGAL_PAGES }

const linkClass = "rf-footer-link"
const labelClass = "rf-shell-label text-micro font-medium leading-4"

export default async function Footer() {
  const { categories } = await getCatalogMeta().catch(() => ({ categories: [] }))
  const topLevel = categories.filter((c) => !c.parentId)
  // Keep the existing configuration gates for optional footer destinations.
  const affiliate = await getPublicAffiliateConfig()
  const contact = parseContact()

  return (
    <footer className="rf-site-footer relative bg-band text-white">
      {/* Decorative closing artwork; the links and required text below stay on the solid band. */}
      <FooterSunset />
      <div className="content-container py-8 desktop:py-12">
        <Logo link={LocalizedClientLink} />

        <div className="rf-footer-navigation">
          <nav aria-label="Shop" className="rf-footer-shop">
            <div className="rf-footer-group rf-footer-browse">
              <h2 id="footer-shop" className={labelClass}>Shop</h2>
              <ul aria-labelledby="footer-shop" className="rf-footer-list rf-footer-list-paired">
                <li><LocalizedClientLink className={linkClass} href="/store">All products</LocalizedClientLink></li>
                <li><LocalizedClientLink className={linkClass} href="/brands">Brands</LocalizedClientLink></li>
              </ul>
            </div>

            {topLevel.length > 0 && (
              <div className="rf-footer-group">
                <h3 id="footer-categories" className={labelClass}>Categories</h3>
                <ul aria-labelledby="footer-categories" className="rf-footer-list">
                  {topLevel.map((c) => (
                    <li key={c.id}>
                      <LocalizedClientLink className={linkClass} href={`/categories/${c.handle}`} data-testid="category-link">{c.name}</LocalizedClientLink>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="rf-footer-group">
              <h3 id="footer-strains" className={labelClass}>Shop by strain</h3>
              <ul aria-labelledby="footer-strains" className="rf-footer-list">
                {STRAIN_TYPES.map((s) => (
                  <li key={s.value}><LocalizedClientLink className={linkClass} href={`/store?strain=${s.value}`}>{s.label}</LocalizedClientLink></li>
                ))}
              </ul>
            </div>
          </nav>

          <nav aria-label="Account" className="rf-footer-group">
            <h2 id="footer-account" className={labelClass}>Account</h2>
            <ul aria-labelledby="footer-account" className="rf-footer-list rf-footer-list-paired">
              <li><LocalizedClientLink className={linkClass} href="/account">Sign in</LocalizedClientLink></li>
              <li><LocalizedClientLink className={linkClass} href="/account/orders">Orders</LocalizedClientLink></li>
              <li><LocalizedClientLink className={linkClass} href="/cart">Cart</LocalizedClientLink></li>
              {affiliate?.accept_applications ? (
                <li><LocalizedClientLink className={linkClass} href="/affiliates">Become an affiliate</LocalizedClientLink></li>
              ) : null}
            </ul>
          </nav>

          <div className="rf-footer-group">
            <nav aria-label="Help and legal">
              <h2 id="footer-help" className={labelClass}>Help</h2>
              <ul aria-labelledby="footer-help" className="rf-footer-list rf-footer-list-paired">
                <li><LocalizedClientLink className={linkClass} href="/help">Help and FAQ</LocalizedClientLink></li>
                <li><LocalizedClientLink className={linkClass} href="/about">About</LocalizedClientLink></li>
                {LEGAL_PAGES.map((page) => (
                  <li key={page.slug}>
                    <LocalizedClientLink className={linkClass} href={`/legal/${page.slug}`}>{page.label}</LocalizedClientLink>
                  </li>
                ))}
                {affiliate?.accept_applications ? (
                  <li><LocalizedClientLink className={linkClass} href="/affiliates/terms">Affiliate terms</LocalizedClientLink></li>
                ) : null}
              </ul>
            </nav>

            {contact.channels.length > 0 && (
              <div className="mt-4" data-testid="footer-contact">
                <h2 id="footer-contact" className={labelClass}>Contact</h2>
                <ul aria-labelledby="footer-contact" className="rf-footer-list">
                  {contact.channels.map((c) => (
                    <li key={c.id} className="min-w-0">
                      <a className={linkClass} href={c.href} {...(c.href.startsWith("https://") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
                        {c.label}: {c.display}
                      </a>
                    </li>
                  ))}
                </ul>
                {contact.hours && <p className="text-note">{contact.hours}</p>}
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 border-t border-hairline-strong pt-4 text-note leading-relaxed">
          <div className="max-w-2xl">
            <p>
              For adults 21 and older only. Keep out of reach of children and
              pets. Do not drive or operate machinery after use. Cannabis has
              not been evaluated by the FDA.
            </p>
            {showsPrivacyChoice(getTrackingConfig()) && (
              <div className="mt-3 inline-block rounded-panel bg-panel px-2 text-fg">
                <PrivacyChoices mode="opt-out" />
              </div>
            )}
          </div>
          <span className="rf-shell-label text-micro">License no. pending</span>
          <p className="text-note">&copy; {new Date().getFullYear()} Rapid Fire. All rights reserved.</p>
        </div>
      </div>
    </footer>
  )
}
