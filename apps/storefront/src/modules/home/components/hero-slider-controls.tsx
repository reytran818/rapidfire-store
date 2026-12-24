"use client"

import { useEffect, useRef } from "react"
import { mountHeroSlider } from "./hero-slider-controller"

/** Only navigation hydrates; every slide and the first eager picture are static public HTML. */
export default function HeroSliderControls() {
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const hero = marker.current?.parentElement
    if (hero) return mountHeroSlider(hero)
  }, [])
  return <span ref={marker} hidden />
}
