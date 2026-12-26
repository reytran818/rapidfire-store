"use client"

import { overlayShell } from "@lib/performance/overlay-loaders"
import dynamic from "next/dynamic"
import { useEffect, useState } from "react"
import type { OverlayProps } from "./content"

export type { OverlayProps } from "./content"
export type { OverlaySize, OverlayVariant } from "./types"

const Content = dynamic(overlayShell.draw as typeof overlayShell.load, { ssr: false })

/** Closed overlays contribute no dialog implementation to the initial bundle. */
export default function Overlay(props: OverlayProps) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => { if (props.open) setMounted(true) }, [props.open])
  return props.open || mounted ? <Content {...props} /> : null
}
