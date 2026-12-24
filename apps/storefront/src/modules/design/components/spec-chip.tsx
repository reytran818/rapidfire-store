import { clsx as clx } from "clsx"
import { HTMLAttributes } from "react"

type SpecChipProps = HTMLAttributes<HTMLSpanElement> & {
  /** Micro-label shown before the value, e.g. "TIER". */
  label?: string
  value: string
  /** black = filled black pill (feelings), neutral = light grey pill. */
  tone?: "black" | "neutral"
  size?: "sm" | "md"
}

/** Square uppercase specification label in the original storefront language. */
export default function SpecChip({
  label,
  value,
  tone = "neutral",
  size = "sm",
  className,
  ...props
}: SpecChipProps) {
  const effect = tone === "black" && size === "md"
  return (
    <span
      className={clx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-chip",
        effect
          ? "min-h-[2.4375rem] px-5 text-body uppercase tracking-label"
          : "font-sans uppercase " +
              (size === "sm" ? "min-h-6 px-2 text-micro" : "min-h-8 px-3 text-xs"),
        tone === "black" && "bg-fg text-canvas",
        tone === "neutral" && "bg-panel-sunken text-fg",
        className
      )}
      {...props}
    >
      {label && <span className="opacity-70">{label}</span>}
      <span className="font-medium">{value}</span>
    </span>
  )
}
