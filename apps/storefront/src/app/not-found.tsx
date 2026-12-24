import { actionButtonClasses } from "@modules/design/components/action-button-classes"
import { Metadata } from "next"
import Link from "next/link"

export const metadata: Metadata = {
  title: "404",
  description: "Something went wrong",
}

export default function NotFound() {
  return (
    <main id="main-content" className="content-container py-8 desktop:py-12">
      <div className="mx-auto grid min-h-96 max-w-prose content-center gap-6" data-rf-accent="empty">
        <div className="grid gap-3">
          <div aria-hidden="true" className="w-11 border-t-2 border-hairline-strong" />
          <h1 className="text-balance font-display text-section-title font-bold text-fg">Page not found</h1>
          <p className="text-prose text-fg-muted">
            The page you tried to access does not exist.
          </p>
        </div>
        <Link href="/" className={actionButtonClasses({ size: "lg", fullWidth: true })}>
          Go to home
        </Link>
      </div>
    </main>
  )
}
