import { clsx as clx } from "clsx"
import { ElementType, HTMLAttributes } from "react"

type PanelProps = HTMLAttributes<HTMLElement> & {
  as?: ElementType
  tone?: "default" | "raised" | "sunken"
  /** Lifts the border on hover (use on clickable panels). */
  interactive?: boolean
}

const tones = {
  default: "bg-panel",
  raised: "bg-panel-raised border-transparent",
  sunken: "bg-panel-sunken border-transparent",
}

/** Flat card: white with a hairline border (or light grey for stat tiles). */
export default function Panel({
  as: Component = "div",
  tone = "default",
  interactive,
  className,
  children,
  ...props
}: PanelProps) {
  return (
    <Component
      className={clx(
        "relative rounded-panel border border-hairline",
        tones[tone],
        interactive &&
          "duration-fast ease-standard hover:border-hairline-strong",
        className
      )}
      {...props}
    >
      {children}
    </Component>
  )
}
