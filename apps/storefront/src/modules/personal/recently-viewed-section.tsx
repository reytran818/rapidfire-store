"use client"

import dynamic from "next/dynamic"
import { useNearViewport } from "@lib/hooks/use-near-viewport"

const Content = dynamic(() => import("./recently-viewed-content"), { ssr: false })

/** History remains local; its optional cards and request code load near their section. */
export default function RecentlyViewedSection(props: { excludeId?: string }) {
  const [ref, near] = useNearViewport()
  return near ? <Content {...props} /> : <div ref={ref} />
}
