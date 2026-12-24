const STAR =
  "M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3 6.1 20.6l1.3-6.6L2.5 9.4l6.6-.8L12 2.5z"

const Row = ({ size, filled }: { size: number; filled: boolean }) => (
  <span className="flex" aria-hidden>
    {Array.from({ length: 5 }, (_, i) => (
      <svg key={i} width={size} height={size} viewBox="0 0 24 24" className="shrink-0">
        <path
          d={STAR}
          fill={filled ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth={filled ? 0 : 1.5}
          strokeLinejoin="round"
        />
      </svg>
    ))}
  </span>
)

/**
 * Five stars filled to `value` (0 to 5, fractions allowed). One accessible name for the whole row; the shapes are
 * hidden from assistive technology. Currentcolor, so it follows the mode.
 */
export default function Stars({ value, size = 18, label }: { value: number; size?: number; label?: string }) {
  const pct = Math.max(0, Math.min(5, value)) * 20
  return (
    <span
      role="img"
      aria-label={label ?? `${value} out of 5 stars`}
      className="relative inline-flex align-middle text-fg"
    >
      <span className="text-fg-faint">
        <Row size={size} filled={false} />
      </span>
      <span className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${pct}%` }}>
        <Row size={size} filled />
      </span>
    </span>
  )
}
