"use client"

import { Portal } from "@headlessui/react"
import { toastHost } from "@lib/context/toast-host"

/**
 * The place for messages ("Removed ... Undo") while this dialog is there, also on its way out: until it is gone, the page behind
 * it is out of use. It is part of the dialog, so they can be used, but beside its panel, which moves with the finger and cuts off
 * what stands over its edge. `.rf-overlay-messages` (globals.css) keeps them above the panel's own bar.
 */
export default function OverlayMessages() {
  return (
    <Portal>
      <div ref={toastHost} className="rf-overlay-messages" />
    </Portal>
  )
}
