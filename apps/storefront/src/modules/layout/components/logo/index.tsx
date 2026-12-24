import type LocalizedClientLink from "@modules/common/components/localized-client-link"

/**
 * The round RF mark linking home. Callers pass the link component: (main) code passes the shared
 * localized-client-link and the checkout and bare layouts pass localized-client-link/outer. The type
 * import keeps this file from importing either: Next records every client module a server file
 * imports as a client reference of its route entry (see localized-client-link/outer.tsx).
 */
export default function Logo({
  link: Link,
  ...props
}: {
  link: typeof LocalizedClientLink
  "data-testid"?: string
}) {
  return (
    <Link
      href="/"
      aria-label="Rapid Fire home"
      className="rf-logo inline-grid min-h-11 min-w-11 shrink-0 place-items-center rounded-full"
      {...props}
    >
      <span className="rf-logo-mark size-10" aria-hidden />
    </Link>
  )
}
