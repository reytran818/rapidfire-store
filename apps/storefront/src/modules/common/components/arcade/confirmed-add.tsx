import type { CSSProperties } from "react"
import Sticker from "@modules/common/icons/sticker"

type Point = { x: number; y: number }

/** Mount only at the settled-add boundary, keyed by its existing success event.
 * Coordinates are viewport centres, measured once by that owner. Never derive
 * confirmation from an optimistic quantity, a pending flag or a route mount.
 */
export default function ConfirmedAdd({
  confirmed = false,
  from,
  to,
}: {
  confirmed?: boolean
  from: Point
  to: Point
}) {
  if (!confirmed || ![from.x, from.y, to.x, to.y].every(Number.isFinite)) return null

  return (
    <span
      aria-hidden
      data-rf-add-confirmed="true"
      className="rf-arcade-flight"
      style={{
        "--rf-flight-from-x": `${from.x}px`,
        "--rf-flight-from-y": `${from.y}px`,
        "--rf-flight-to-x": `${to.x}px`,
        "--rf-flight-to-y": `${to.y}px`,
      } as CSSProperties}
    >
      <Sticker shape="bolt" size={18} />
    </span>
  )
}
