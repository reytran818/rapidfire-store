import { clsx as clx } from "clsx"
import { ReactNode } from "react"

/**
 * Black title band with an action-colour stripe (spec 3.10): 130px tall, 65 on
 * phones, centred bold h1 (24px, 16 on phones) and an optional subtitle.
 * While a hero is on the page the thin announcement strip hides (globals.css).
 */
export default function Hero({
  title,
  subtitle,
  children,
  className,
}: {
  title: string
  subtitle?: string | null
  children?: ReactNode
  className?: string
}) {
  return (
    <div data-hero className={clx("rf-hero flex items-center justify-center", className)}>
      <div className="mx-auto flex w-full max-w-[768px] flex-col items-center px-5 py-3 text-center">
        <h1 className="font-display text-hero font-bold">{title}</h1>
        {subtitle && (
          <p className="mt-1 line-clamp-2 max-w-[656px] text-hero-sub">{subtitle}</p>
        )}
        {children}
      </div>
    </div>
  )
}
