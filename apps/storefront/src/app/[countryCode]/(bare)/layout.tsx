import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"
import Logo from "@modules/layout/components/logo"
import { StreamedRoute } from "@modules/common/components/arcade/boundary"

// Bare layout for pages reached from an email link (unsubscribe, confirm subscription). Deliberately NOT the store
// layout: no nav, bag, product modal, upsells or tracking, so these pages show no catalog and need no age gate.
// See lib/age-exempt.ts.
export default function BareLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="original-bare relative min-h-screen w-full bg-canvas" data-clarity-mask="True" data-rf-arcade="1">
      <span hidden data-no-tabbar />
      <header className="flex min-h-header items-center justify-center border-b border-hairline">
        <Logo link={LocalizedClientLink} />
      </header>
      <main id="main-content" tabIndex={-1} className="outline-none">
        <StreamedRoute>{children}</StreamedRoute>
      </main>
      <footer className="px-6 py-8 text-center text-small-regular text-ui-fg-subtle">
        <p>&copy; {new Date().getFullYear()} Rapid Fire</p>
      </footer>
    </div>
  )
}
