"use client"

import dynamic from "next/dynamic"
import { useEffect, useRef, useState } from "react"

const Placeholder = () => <div className="min-h-[44px]" aria-live="polite" />
const Form = dynamic(() => import("./review-form"), { ssr: false, loading: Placeholder })

/** Keep the original empty region and its 400 px eligibility threshold. */
export default function DeferredReviewForm(props: { productId: string; productName: string }) {
  const root = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!root.current) return
    if (typeof IntersectionObserver === "undefined") {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        setNear(true)
      }
    }, { rootMargin: "400px" })
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  return near ? <Form {...props} /> : <div ref={root} className="min-h-[44px]" aria-live="polite" />
}
