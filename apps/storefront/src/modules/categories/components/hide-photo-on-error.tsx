"use client"

import { useEffect, useRef } from "react"

/**
 * Guard for the category band's decorative pictures. It watches the band's own <img> elements (no second request)
 * and marks the frame `data-photo-failed` when one cannot be loaded: before hydration only the SHARP picture
 * (`.rf-cat-hero-photo`) is judged (`complete` with no natural width), because the lazy fill is display:none below 768px
 * and with `--cat-hero-fill: none`, never loads, and may still report `complete` (review round 3, finding 3); later, an
 * `error` event on the sharp picture marks it, while an `error` on the fill hides ONLY the fill, so a loaded sharp
 * picture is never hidden by the fill's own failed load (review round 4, finding 4). The marked frame turns invisible but keeps its box;
 * the band's height never depends on the picture, so a failure never moves the page (CLS) and the band shows the
 * plain black header.
 */
export default function HidePhotoOnError() {
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const frame = marker.current?.closest<HTMLElement>("[data-hero-frame]")
    if (!frame) return
    const fail = () => frame.setAttribute("data-photo-failed", "")
    const photo = frame.querySelector<HTMLImageElement>("img.rf-cat-hero-photo")
    const fill = frame.querySelector<HTMLImageElement>("img.rf-cat-hero-fill")
    const hideFill = () => {
      if (fill) fill.style.visibility = "hidden"
    }
    if (photo && photo.complete && photo.naturalWidth === 0) fail()
    photo?.addEventListener("error", fail)
    fill?.addEventListener("error", hideFill)
    return () => {
      photo?.removeEventListener("error", fail)
      fill?.removeEventListener("error", hideFill)
    }
  }, [])
  return <span ref={marker} hidden />
}
