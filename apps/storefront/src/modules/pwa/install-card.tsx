"use client"

import ActionButton from "@modules/design/components/action-button"

export default function InstallCard({ canPrompt, onInstall, onDismiss }: {
  canPrompt: boolean
  onInstall: () => void
  onDismiss: () => void
}) {
  return (
    <section
      aria-label="Install the Rapid Fire app"
      data-testid="install-prompt"
      className="rf-shell-notice rf-toast-in fixed inset-x-0 z-tabbar mx-auto flex w-[calc(100%-32px)] max-w-[460px] items-center gap-3 rounded-btn border border-hairline-strong bg-canvas p-3"
      style={{
        bottom: "calc(var(--rf-bottom-offset) + var(--rf-bottom-lift, 0px) + 12px)",
      }}
    >
      <div className="min-w-0 flex-1">
        <p className="font-display text-body font-bold">Add Rapid Fire to your home screen</p>
        <p className="text-note text-fg-muted">
          {canPrompt
            ? "Open it like an app: one tap, full screen, faster every time."
            : "Tap Share, then Add to Home Screen, to open it like an app."}
        </p>
      </div>
      {canPrompt && (
        <ActionButton size="sm" onClick={onInstall} data-testid="install-accept">
          Install
        </ActionButton>
      )}
      <ActionButton
        size="sm"
        variant="ghost"
        onClick={onDismiss}
        data-testid="install-dismiss"
        aria-label="Not now, do not ask again for a month"
      >
        Not now
      </ActionButton>
    </section>
  )
}
