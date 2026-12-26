"use client"

import { Dialog, Transition } from "@headlessui/react"
import { clsx as clx } from "clsx"
import { useIsPhone } from "@lib/hooks/use-is-phone"
import { Fragment, ReactNode } from "react"
import { OverlayHeader } from "./header"
import OverlayMessages from "./messages"
import SheetOverlay from "./sheet"

import type { OverlaySize, OverlayVariant } from "./types"
export type { OverlaySize, OverlayVariant }

export type OverlayProps = {
  open: boolean
  onClose: () => void
  /** modal (centred on desktop, bottom sheet on phones), left drawer, or top panel. */
  variant?: OverlayVariant
  size?: OverlaySize
  /** Visible title; also the dialog's accessible name. */
  title?: ReactNode
  /** Accessible name when there is no visible title. */
  label?: string
  /** Hide the built-in header (the content brings its own close button). */
  bare?: boolean
  /** Its content has a `FirstField`: on a phone the sheet is there before the tap that opens it is over. The others need not hurry. */
  typing?: boolean
  children: ReactNode
  "data-testid"?: string
  /** Extra classes for the panel. */
  className?: string
}

// Panel geometry per size (spec 3.2, 3.7, 3.8, 3.10).
const SIZE_CLASS: Record<OverlaySize, string> = {
  // full-viewport scroller, 1440 max, centred
  product: "h-dvh small:max-w-modal-product",
  // 768 max, full height, hairline border at tablet and up
  bag: "h-dvh small:max-w-modal-bag small:border-x small:border-t small:border-hairline-strong",
  // wide address sheet
  sm: "mt-[72px] max-h-[calc(100dvh-72px)] small:mt-0 small:w-[79vw] small:max-w-[1064px] small:min-h-[min(658px,100dvh)] small:max-h-[calc(100dvh-48px)]",
  // filter/sort sheet: about four fifths of the screen on phones
  sheet: "h-[min(82dvh,calc(100dvh-72px))] small:h-auto small:max-h-[85dvh] small:max-w-modal-sm",
}

/**
 * Dialog shell for every overlay. Built on Headless UI's Dialog, so it has
 * role="dialog" with aria-modal, traps focus, closes on Escape and on backdrop
 * click, locks page scroll and restores focus to the opener. Opening and
 * closing is driven by URL params (see use-url-overlay) so Back closes it.
 */
function ModalOverlay({
  open,
  onClose,
  variant = "modal",
  size = "sm",
  title,
  label,
  bare,
  children,
  className,
  "data-testid": testId,
}: OverlayProps) {
  const isDrawer = variant === "drawer"
  const isTop = variant === "top"

  const header = !bare && <OverlayHeader title={title} onClose={onClose} />

  return (
    <Transition show={open} as={Fragment} appear>
      <Dialog
        as="div"
        className={clx("relative", isDrawer ? "z-drawer" : "z-overlay")}
        onClose={onClose}
        aria-label={title ? undefined : label}
      >
        <Transition.Child
          as={Fragment}
          enter="ease-standard duration-base"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-standard duration-base"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="rf-overlay-backdrop fixed inset-0 bg-overlay" aria-hidden />
        </Transition.Child>

        {isDrawer ? (
          <div className="fixed inset-y-0 left-0 flex max-w-full">
            <Transition.Child
              as={Fragment}
              enter="transform transition ease-standard duration-slow"
              enterFrom="-translate-x-full"
              enterTo="translate-x-0"
              leave="transform transition ease-standard duration-slow"
              leaveFrom="translate-x-0"
              leaveTo="-translate-x-full"
            >
              <Dialog.Panel
                data-testid={testId}
                data-rf-overlay={size}
                className={clx(
                  "flex h-dvh w-drawer max-w-full flex-col overflow-y-auto rounded-r-modal bg-panel-raised",
                  className
                )}
              >
                {children}
              </Dialog.Panel>
            </Transition.Child>
          </div>
        ) : isTop ? (
          <div className="fixed inset-x-0 top-0 flex justify-center">
            <Transition.Child
              as={Fragment}
              enter="transform transition ease-standard duration-slow"
              enterFrom="-translate-y-4 opacity-0"
              enterTo="translate-y-0 opacity-100"
              leave="transform transition ease-exit duration-fast"
              leaveFrom="translate-y-0 opacity-100"
              leaveTo="-translate-y-4 opacity-0"
            >
              <Dialog.Panel
                data-testid={testId}
                data-rf-overlay={size}
                className={clx(
                  "relative flex w-full flex-col overflow-hidden rounded-b-modal bg-panel-raised",
                  className
                )}
              >
                {header}
                {children}
              </Dialog.Panel>
            </Transition.Child>
          </div>
        ) : (
          <div className="fixed inset-0 flex items-end justify-center small:items-center small:p-0">
            <Transition.Child
              as={Fragment}
              enter="transform transition ease-enter duration-slow"
              enterFrom="translate-y-8 opacity-0 small:translate-y-2 small:scale-[0.98]"
              enterTo="translate-y-0 opacity-100 small:scale-100"
              leave="transform transition ease-exit duration-fast"
              leaveFrom="translate-y-0 opacity-100"
              leaveTo="translate-y-8 opacity-0"
            >
              <Dialog.Panel
                data-testid={testId}
                data-rf-overlay={size}
                data-rf-arcade={size === "bag" || size === "sm" ? "1" : undefined}
                className={clx(
                  "relative flex w-full max-h-modal flex-col overflow-hidden rounded-t-modal bg-panel-raised small:rounded-modal",
                  SIZE_CLASS[size],
                  className
                )}
              >
                {header}
                {children}
              </Dialog.Panel>
            </Transition.Child>
          </div>
        )}
        <OverlayMessages />
      </Dialog>
    </Transition>
  )
}

/**
 * Every overlay goes through here. Below 768px a modal becomes a bottom sheet
 * (drag to dismiss, half and full snap points, see ./sheet.tsx); from 768px
 * up it stays the centred modal. Drawers and the top search panel are the
 * same everywhere.
 */
export default function Overlay(props: OverlayProps) {
  const phone = useIsPhone()
  if (phone && (props.variant ?? "modal") === "modal") {
    return <SheetOverlay {...props} />
  }
  return <ModalOverlay {...props} />
}
