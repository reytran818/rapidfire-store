export default function SkeletonAccount() {
  return (
    <div className="rf-ux-loading grid min-w-0 gap-6">
      <p className="sr-only" role="status">Loading your account</p>
      <div aria-hidden="true" className="grid gap-4">
        <div className="bg-band p-4 small:p-6">
          <div className="h-8 w-48 max-w-full rounded-panel bg-hairline-strong" />
        </div>
        <div className="grid gap-4 rounded-panel border border-hairline bg-panel p-4 small:p-6">
          <div className="h-6 w-40 max-w-full rounded-panel bg-panel-sunken" />
          <div className="h-4 w-3/4 rounded-panel bg-panel-sunken" />
          <div className="min-h-11 w-32 rounded-btn bg-panel-sunken" />
        </div>
      </div>
    </div>
  )
}
