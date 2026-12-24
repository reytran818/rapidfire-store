import SkeletonProductPreview from "@modules/skeletons/components/skeleton-product-preview"

/** Listing skeleton: the filter panel and the same full-width tile grid. */
export default function SkeletonListing({ tiles = 12 }: { tiles?: number }) {
  return (
    <div
      className="content-container flex flex-col items-stretch gap-6 pb-10"
      role="status"
      aria-busy="true"
      aria-label="Loading products"
    >
      <div
        className="w-full rounded-panel border border-hairline bg-panel p-4 small:p-5"
        aria-hidden
      >
        <div className="skeleton mb-0 min-h-11 w-full small:mb-4" />
        <div className="hidden grid-cols-2 gap-3 small:grid small:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="skeleton min-h-11" />
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="skeleton mb-4 h-8 w-56 small:h-[52px]" />
        <ul className="grid grid-cols-2 gap-4 xsmall:grid-cols-3 small:grid-cols-4 medium:grid-cols-5">
          {Array.from({ length: tiles }).map((_, i) => (
            <li key={i}>
              <SkeletonProductPreview />
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
