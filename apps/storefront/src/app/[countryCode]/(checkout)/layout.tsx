import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"
import ChevronDown from "@modules/common/icons/chevron-down"
import Logo from "@modules/layout/components/logo"
import { StreamedRoute } from "@modules/common/components/arcade/boundary"

export default function CheckoutLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className="rf-checkout-layout relative w-full bg-canvas desktop:min-h-screen" data-clarity-mask="True" data-rf-arcade="1">
      {/* Focused flow: no bottom tab bar (see body:has([data-no-tabbar]) in globals.css). */}
      <span hidden data-no-tabbar />
      <header className="min-h-header border-b border-hairline">
        <nav aria-label="Checkout" className="content-container grid min-h-header grid-cols-[1fr_auto_1fr] items-center">
          <LocalizedClientLink
            href="/cart"
            className="flex min-h-11 items-center gap-x-1 font-ui text-button font-medium text-fg hover:underline"
            data-testid="back-to-cart-link"
          >
            <ChevronDown className="rotate-90" size={16} />
            <span className="hidden desktop:block">Back to your cart</span>
            <span className="block desktop:hidden">Back</span>
          </LocalizedClientLink>
          <Logo link={LocalizedClientLink} data-testid="store-link" />
          <div />
        </nav>
      </header>
      <main id="main-content" className="relative" data-testid="checkout-container"><StreamedRoute>{children}</StreamedRoute></main>
    </div>
  )
}
