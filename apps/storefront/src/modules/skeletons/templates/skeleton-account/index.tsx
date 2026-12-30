export default function SkeletonAccount() {
  return (
    <div className="rf-ux-loading content-container grid min-w-0 gap-6 py-6">
      <p className="sr-only" role="status">Loading your account</p>
      <div aria-hidden="true" className="grid min-w-0 gap-5">
        <div className="h-10 w-48 max-w-full rounded-panel bg-panel-sunken" />
        <div className="grid min-w-0 gap-4 rounded-panel border border-hairline bg-panel desktop:grid-cols-2">
          <div className="grid gap-6 bg-band p-6">
            <div className="h-4 w-1/2 bg-hairline-strong" />
            <div className="h-8 w-3/4 bg-hairline-strong" />
            <div className="h-2 bg-hairline-strong" />
          </div>
          <div className="grid gap-4 p-4">
            <div className="grid grid-cols-3 gap-2">
              {[0, 1, 2].map((i) => <div key={i} className="aspect-square max-w-28 rounded-tile bg-panel-sunken" />)}
            </div>
            <div className="min-h-11 bg-panel-sunken" />
          </div>
        </div>
      </div>
    </div>
  )
}
