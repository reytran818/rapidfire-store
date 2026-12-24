import { clsx as clx } from "clsx"
import { ReactNode } from "react"

type SectionHeadingProps = {
  title: ReactNode
  id?: string
  leading?: ReactNode
  description?: string
  action?: ReactNode
  as?: "h1" | "h2" | "h3"
  className?: string
}

/** Bold title with a muted one-line subtitle and an optional right-aligned action. */
export default function SectionHeading({
  title,
  id,
  leading,
  description,
  action,
  as: Heading = "h2",
  className,
}: SectionHeadingProps) {
  return (
    <div className={clx("flex items-end justify-between gap-4", className)}>
      <div className="flex min-w-0 flex-col gap-1">
        <Heading id={id} className="flex items-center gap-2 font-display text-title font-semibold tracking-tight">
          {leading}
          <span className="min-w-0">{title}</span>
        </Heading>
        {description && (
          <p className="text-note text-fg-muted">{description}</p>
        )}
      </div>
      {action}
    </div>
  )
}
