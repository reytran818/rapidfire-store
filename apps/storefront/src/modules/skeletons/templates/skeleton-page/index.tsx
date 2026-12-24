export default function SkeletonPage() {
  return (
    <div className="rf-ux-loading content-container min-h-screen py-8 desktop:py-12">
      <p className="sr-only" role="status">Loading page</p>
      <div aria-hidden="true" className="grid max-w-prose gap-4">
        <div className="h-8 w-1/2 rounded-panel bg-panel-raised" />
        <div className="h-4 w-4/5 rounded-panel bg-panel-raised" />
        <div className="h-4 w-3/5 rounded-panel bg-panel-raised" />
      </div>
    </div>
  )
}
