"use client"

import Link from "next/link"
import { useAgeOk } from "@lib/hooks/use-age-ok"
import { useParams } from "next/navigation"
import React from "react"

/**
 * Use this component to create a Next.js `<Link />` that persists the current country code in the url,
 * without having to explicitly pass it as a prop.
 */
const LocalizedClientLink = ({
  children,
  href,
  fullNavigation = false,
  ...props
}: {
  children?: React.ReactNode
  href: string
  fullNavigation?: boolean
  className?: string
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void
  passHref?: true
  prefetch?: boolean | null
  [x: string]: unknown
}) => {
  const { countryCode } = useParams()
  const confirmed = useAgeOk()

  if (fullNavigation) {
    return <a href={`/${countryCode}${href}`} {...props}>{children}</a>
  }

  return (
    <Link
      href={`/${countryCode}${href}`}
      {...props}
      prefetch={confirmed && !props["data-no-speculation"] ? props.prefetch : false}
    >
      {children}
    </Link>
  )
}

export default LocalizedClientLink
