import { clsx as clx } from "clsx"

/** Grey stat tile: mono label over a mono value (THC, CBD). Spec 3.7: padding 20/50, radius 8. */
export default function StatTile({
  label,
  value,
  className,
}: {
  label: string
  value: string
  className?: string
}) {
  return (
    <div
      className={clx(
        "flex min-w-[8rem] flex-col items-center gap-2 rounded-panel border border-hairline bg-panel px-8 py-5 text-center font-sans text-body",
        className
      )}
    >
      <span className="text-fg-muted">{label}</span>
      <span className="font-bold text-fg">{value}</span>
    </div>
  )
}
