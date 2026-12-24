"use client"

import { useToastState } from "@lib/context/toast-context"
import { toastRegion } from "@lib/performance/overlay-loaders"
import dynamic from "next/dynamic"
import { useEffect, useState } from "react"

const Region = dynamic(toastRegion.load, { ssr: false })

export default function DeferredToastRegion() {
  const { toasts } = useToastState()
  const [mounted, setMounted] = useState(false)
  useEffect(() => { if (toasts.length) setMounted(true) }, [toasts.length])
  return toasts.length || mounted ? <Region /> : null
}
