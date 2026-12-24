"use client"

import { useMeasuredHeight } from "@lib/hooks/measure-height"
import { HTMLAttributes } from "react"

/**
 * A block whose rendered height is published on the root as `name` (see useMeasuredHeight), so the
 * spacer that holds its place on phones always matches it, whatever its content and text size.
 */
export default function MeasuredBlock({
  name,
  ...props
}: HTMLAttributes<HTMLDivElement> & { name: `--rf-${string}-measured` }) {
  const ref = useMeasuredHeight<HTMLDivElement>(name)
  return <div ref={ref} {...props} />
}
