import { clsx as clx } from "clsx"
import { HTMLAttributes } from "react"

/** Square uppercase label with a hairline edge. */
export default function Chip({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={clx(
        "inline-flex items-center whitespace-nowrap rounded-chip border border-hairline-strong bg-panel px-1.5 py-0.5 font-sans text-chip uppercase tracking-label",
        className
      )}
      {...props}
    >
      {children}
    </span>
  )
}
