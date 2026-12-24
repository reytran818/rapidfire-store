/**
 * Sticker icons (docs/ux-design/README.md, N5): the owner-approved bolt style reused for a few highlight marks.
 * Filled #FFC21A with a thin #1d1d1f outline (1.2 on a 24 viewBox), round joins and a faint 1 px shadow, inline SVG only.
 * The bolt is the exact path of the product card's popular-size bolt.
 *
 * Use for highlights only (popular size, recorded order, confirmed success), at most one or two per card or section.
 * Navigation and control icons stay line icons; warnings and compliance marks never become stickers.
 * Decorative: always aria-hidden, the adjacent text carries the meaning.
 */
export type StickerShape = "bolt" | "receipt" | "check"

/** The two sticker colours. Exported so the footer sunset can draw its leaf and pre-roll in the same family; they are declared nowhere else. */
export const STICKER_FILL = "#FFC21A"
export const STICKER_INK = "#1d1d1f"
const FILL = STICKER_FILL
const INK = STICKER_INK

/** The bolt outline, exported so larger artwork (the footer sunset) draws the same bolt without copying it. */
export const STICKER_BOLT_PATH = "M13.5 2 5 13.2h5.6L9.6 22 19 10.2h-5.7L13.5 2Z"

const SHAPES = {
  bolt: <path d={STICKER_BOLT_PATH} fill={FILL} stroke={INK} strokeWidth="1.2" strokeLinejoin="round" />,
  receipt: (
    <>
      <path d="M6 2.8h12v18.4l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4V2.8Z" fill={FILL} stroke={INK} strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M9 8h6M9 11.5h6M9 15h3.5" fill="none" stroke={INK} strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="9.4" fill={FILL} stroke={INK} strokeWidth="1.2" />
      <path d="m7.8 12.4 2.8 2.8 5.6-6" fill="none" stroke={INK} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
}

export default function Sticker({
  shape = "bolt",
  size = 14,
  className = "",
}: {
  shape?: StickerShape
  /** Rendered size in px: 14 to 20 for highlight marks, 24 for the size-chip corner bolt (CHIP_BOLT_SIZE). */
  size?: 14 | 16 | 18 | 20 | 24
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden
      focusable={false}
      className={`drop-shadow-[0_0_1px_rgb(0_0_0/0.6)] ${className}`.trim()}
    >
      {SHAPES[shape]}
    </svg>
  )
}

/**
 * The popular-size bolt on a size chip's top-right corner, shared by the product cards, the product page and the product
 * pop-up so they never drift apart. Owner, 2026-12-02: the bolt is part of the brand and must be big and easy to see, so it
 * is drawn at 24 px (it was 14) and overlaps the chip corner like a sticker. The chip must be `relative`.
 */
export const CHIP_BOLT_SIZE = 24

export function ChipBolt() {
  return (
    <span className="rf-chip-bolt pointer-events-none absolute -right-1.5 -top-3 z-[1]">
      <Sticker shape="bolt" size={CHIP_BOLT_SIZE} />
    </span>
  )
}
