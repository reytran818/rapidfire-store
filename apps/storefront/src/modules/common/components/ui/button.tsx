import clsx from "clsx"
import { ButtonHTMLAttributes, forwardRef } from "react"

// Button Component
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "transparent"
  size?: "small" | "medium" | "large"
  isLoading?: boolean
}

export const Button = /*#__PURE__*/ forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "primary",
      size = "medium",
      isLoading,
      disabled,
      children,
      ...props
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || isLoading}
        className={clsx(
          "inline-flex gap-2 items-center justify-center rounded-btn font-ui font-medium duration-fast ease-standard disabled:pointer-events-none disabled:opacity-50",
          variant === "primary" &&
            "bg-action text-action-fg hover:bg-action-hover active:bg-action-pressed",
          variant === "secondary" &&
            "bg-panel text-fg border border-hairline-strong hover:bg-panel-raised",
          variant === "transparent" && "bg-transparent text-fg-muted hover:bg-panel-raised hover:text-fg",
          size === "small" && "min-h-btn-sm px-3 text-button",
          size === "medium" && "min-h-btn-md px-4 text-button",
          size === "large" && "min-h-btn-lg px-6 text-button",
          className
        )}
        {...props}
      >
        {isLoading ? "Loading..." : children}
      </button>
    )
  }
)
Button.displayName = "Button"
