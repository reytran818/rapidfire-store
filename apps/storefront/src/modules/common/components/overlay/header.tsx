"use client"

import { Dialog } from "@headlessui/react"
import { CloseIcon } from "@modules/design/components/icons"
import { ReactNode } from "react"

export function OverlayHeader({
  title,
  onClose,
  compact,
}: {
  title?: ReactNode
  onClose: () => void
  compact?: boolean
}) {
  return (
    <div
      className={
        compact
          ? "flex shrink-0 items-center justify-between gap-4 px-modal-pad pb-1"
          : "flex shrink-0 items-start justify-between gap-4 px-modal-pad pb-2 pt-5"
      }
    >
      {title ? (
        <Dialog.Title
          className={
            compact
              ? "font-display text-section-title font-bold"
              : "font-display text-modal-title font-bold"
          }
        >
          {title}
        </Dialog.Title>
      ) : (
        <span />
      )}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        data-testid="overlay-close"
        className={
          compact
            ? "-mr-3 flex size-12 shrink-0 items-center justify-center rounded-btn text-fg hover:bg-panel-raised"
            : "-mr-3 -mt-3 flex size-[62px] shrink-0 items-center justify-center rounded-btn text-fg hover:bg-panel-raised"
        }
      >
        <CloseIcon size={30} />
      </button>
    </div>
  )
}
