import { actionButtonClasses } from "@modules/design/components/action-button-classes"

/**
 * The server's own answer when a page cannot be rendered at all (pages/500.tsx and pages/_error.tsx). A cold catalog
 * page whose backend reads fail through every attempt never reaches the app's error boundaries: Next's static
 * renderer rethrows the error to the server error path, which renders these pages. Plain markup only (no client code,
 * no shop data): "Try again" reloads the same address, "Shop all" goes to the catalog.
 */
export default function ServerErrorPage() {
  return (
    <main className="content-container grid justify-items-start gap-4 py-12" data-testid="server-error-page">
      <p className="font-ui text-micro font-medium uppercase">Rapid Fire</p>
      <h1 className="font-display text-display font-bold">Not available right now.</h1>
      <p className="text-body">This page could not be loaded. Please try again in a moment.</p>
      <div className="flex flex-wrap gap-3">
        <a href="" className={actionButtonClasses({ variant: "primary" })}>
          Try again
        </a>
        {/* A plain link on purpose: these pages ship no client runtime, so next/link would not navigate. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/us/store" className={actionButtonClasses({ variant: "outline" })}>
          Shop all
        </a>
      </div>
    </main>
  )
}
