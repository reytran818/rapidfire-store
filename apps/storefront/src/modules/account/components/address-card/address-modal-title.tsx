import { Dialog } from "@headlessui/react"
import X from "@modules/common/icons/x"

export default function AddressModalTitle({
  children,
  close,
}: {
  children: string
  close: () => void
}) {
  return (
    <div className="mb-2 flex shrink-0 items-center justify-between gap-4">
      <Dialog.Title className="font-display text-[1.5rem] font-semibold text-fg">
        {children}
      </Dialog.Title>
      <button
        type="button"
        onClick={close}
        aria-label="Close address form"
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-btn text-fg hover:bg-panel-raised"
        data-testid="close-modal-button"
      >
        <X size={20} aria-hidden="true" />
      </button>
    </div>
  )
}
