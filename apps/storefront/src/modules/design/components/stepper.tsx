"use client"

import { clsx as clx } from "clsx"
import { useRef, type MouseEvent } from "react"
import { MinusIcon, PlusIcon, TrashIcon } from "./icons"

type StepperProps = {
  quantity: number
  onIncrease: (event: MouseEvent<HTMLButtonElement>) => void
  onDecrease: (event: MouseEvent<HTMLButtonElement>) => void
  /** Accessible name of the item, used in the button labels. */
  label: string
  /** Disables "+" (stock limit reached). */
  maxReached?: boolean
  /**
   * Bounded mode (Deals builder): set it (true or false) and minus never turns into the remove
   * button; true disables minus at the lowest quantity. Pass `className="rf-stepper-bounded"` too: it
   * draws the disabled ends as pale dashed wells (globals.css) instead of fading them. Leave it unset
   * everywhere else: those steppers render exactly as before.
   */
  minReached?: boolean
  busy?: boolean
  /** action = the tile/PDP stepper (fills the button's box); outline/compact = bag line. */
  variant?: "action" | "outline" | "compact"
  fullWidth?: boolean
  /** Taller box for the PDP bar (60) and the mobile bar (76). */
  tall?: boolean
  /** The add button just morphed into this stepper: reveal it with the morph animation. */
  enter?: boolean
  className?: string
}

/** "- 1 +" quantity stepper. At quantity 1 the minus button becomes a remove button. */
export default function Stepper({
  quantity,
  onIncrease,
  onDecrease,
  label,
  maxReached,
  minReached,
  busy,
  variant = "outline",
  fullWidth,
  tall,
  enter,
  className,
}: StepperProps) {
  // Which way the number moved, so it can roll up on "+" and down on "-".
  const previous = useRef(quantity)
  const roll = quantity > previous.current ? "rf-roll-up" : quantity < previous.current ? "rf-roll-down" : null
  previous.current = quantity
  const compact = variant === "compact"
  const remove = quantity <= 1 && minReached == null
  const btn = clx(
    "flex shrink-0 self-stretch items-center justify-center disabled:cursor-not-allowed disabled:opacity-40",
    compact ? "w-11" : "w-[var(--rf-stepper-h)]",
    variant === "action" && "hover:bg-action-hover",
    variant === "outline" && "hover:bg-panel-raised",
    compact && "rounded-btn hover:bg-panel-raised",
    tall && "w-1/3"
  )
  return (
    <div
      role="group"
      aria-label={`Quantity of ${label}`}
      aria-busy={busy || undefined}
      className={clx(
        "flex items-stretch overflow-hidden",
        compact
          ? "min-h-11 rounded-btn text-fg"
          : "min-h-stepper rounded-btn",
        variant === "action" && "bg-action text-action-fg",
        variant === "outline" && "border border-hairline-strong bg-panel text-fg",
        tall && "!min-h-pdp-add",
        enter && "rf-morph-in",
        fullWidth ? "w-full" : "w-fit",
        className
      )}
    >
      <button
        type="button"
        onClick={onDecrease}
        disabled={minReached}
        aria-label={remove ? `Remove ${label} from cart` : `Decrease quantity of ${label}`}
        className={btn}
        data-testid="stepper-decrease"
      >
        {remove ? <TrashIcon size={16} /> : <MinusIcon size={16} />}
      </button>
      <span
        aria-live="polite"
        className={clx(
          "flex min-w-8 items-center justify-center px-1 font-mono text-body font-bold tabular-nums",
          (fullWidth || tall) && "flex-1"
        )}
        data-testid="stepper-quantity"
      >
        <span
          key={quantity}
          className={clx("inline-block", roll)}
        >
          {quantity}
        </span>
      </span>
      <button
        type="button"
        onClick={onIncrease}
        disabled={maxReached}
        aria-label={
          maxReached
            ? `Maximum quantity of ${label} reached`
            : `Increase quantity of ${label}`
        }
        className={btn}
        data-again=""
        data-testid="stepper-increase"
      >
        <PlusIcon size={16} />
      </button>
    </div>
  )
}
