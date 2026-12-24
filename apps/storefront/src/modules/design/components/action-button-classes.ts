import { clsx as clx } from "clsx"

// The classes live apart from ActionButton so a server file that only needs them (the not-found
// pages) does not import ActionButton's client link: Next records every client module a server
// file imports as a client reference of its route entry (see localized-client-link/outer.tsx).
export type Variant = "primary" | "dark" | "outline" | "ghost"
export type Size = "sm" | "md" | "lg"

/**
 * Flat buttons. primary = brand-magenta fill with white text, dark = inverse (text colour fill)
 * (checkout), outline = black hairline, ghost = text only.
 */
export const actionButtonClasses = ({
  variant = "primary",
  size = "md",
  fullWidth,
  className,
}: {
  variant?: Variant
  size?: Size
  fullWidth?: boolean
  className?: string
}) =>
  clx(
    "relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-btn font-ui font-medium",
    "duration-fast ease-standard",
    "disabled:pointer-events-none disabled:border-hairline-strong disabled:bg-panel-raised disabled:text-fg-faint aria-disabled:pointer-events-none aria-disabled:opacity-45",
    size === "sm" && "min-h-btn-sm px-4 text-button",
    size === "md" && "min-h-btn-md px-5 text-button",
    size === "lg" && "min-h-btn-lg px-6 text-button",
    variant === "primary" &&
      "border border-hairline-strong bg-action text-action-fg hover:bg-action-hover active:bg-action-pressed",
    variant === "dark" &&
      "border border-hairline-strong bg-fg text-canvas hover:opacity-85 active:opacity-70",
    variant === "outline" &&
      "border border-hairline-strong bg-panel text-fg hover:bg-panel-raised",
    variant === "ghost" && "text-fg-muted hover:bg-panel-raised hover:text-fg",
    fullWidth && "w-full",
    className
  )
