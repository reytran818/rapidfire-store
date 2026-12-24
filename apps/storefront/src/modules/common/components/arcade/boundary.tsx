import { Fragment, type ReactNode } from "react"

/** The owner selected level 2 browsing. Live clearance is still pending. */
export const browsingLevel = (): "1" | "2" =>
  process.env.NEXT_PUBLIC_DEMO_MODE === "true" ? "2" : "1"

/** Keep the review build out of search results without changing live metadata. */
export const previewRobots = () =>
  browsingLevel() === "2" ? { index: false, follow: false } : undefined

/** Keep asynchronous route replay on a non-host fiber without changing the HTML. */
export function StreamedRoute({ children }: { children: ReactNode }) {
  return <Fragment key="rf-streamed-route">{children}</Fragment>
}

/** A server-only route boundary: no provider, storage, pathname effect or new request. */
export default function ArcadeBoundary({ children }: { children: ReactNode }) {
  return <StreamedRoute><span hidden data-rf-arcade="1" data-rf-arcade-route="1" />{children}</StreamedRoute>
}
