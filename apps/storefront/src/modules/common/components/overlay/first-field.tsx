"use client"

import { isCoarsePointer } from "@lib/motion/tokens"
import { ComponentProps, useEffect, useImperativeHandle, useRef } from "react"

/**
 * The keyboard of a phone leaves more than half of the page free when the phone is held upright, and less when it is held sideways.
 * Safari moves a field above it after a tap on the field, but not after the focus below, which must not scroll. So a field that ends in
 * the lower half waits for that tap: the address on a phone held sideways or 320 px wide, or with very large text. Counted from the top
 * of the overlay, because a sheet is still on its way up at this moment.
 */
const underKeyboard = (field: HTMLElement) => {
  if (!isCoarsePointer()) return false
  const overlay = field.closest("[data-rf-overlay]")
  return !!overlay && field.getBoundingClientRect().bottom - overlay.getBoundingClientRect().top > window.innerHeight / 2
}

/**
 * The field that an overlay is opened for: it gets the cursor at every opening. `autoFocus` did not do that on a touch screen. There
 * the dialog library moves the focus to the dialog itself once it is drawn, so only a field that came later kept the cursor. This one
 * waits until the library is done, but no longer: an iPhone opens its keyboard only for a field that has the cursor before the tap is
 * over. So the overlay has to be drawn within the tap: its code comes through `draw` (lib/performance/intent-loader), and a sheet is
 * told that it is there for `typing`.
 */
export default function FirstField({ ref, ...props }: ComponentProps<"input">) {
  const field = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => field.current!, [])
  // The library does its part in an effect as well, right after those of the content. A microtask comes after all of them.
  useEffect(() => queueMicrotask(() => {
    // Safari would scroll down to a sheet that is still below the screen.
    if (field.current && !underKeyboard(field.current)) field.current.focus({ preventScroll: true })
  }), [])
  return <input {...props} ref={field} />
}
