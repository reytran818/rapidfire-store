const SkeletonProductPreview = () => {
  return (
    <div className="animate-pulse overflow-hidden rounded-tile bg-panel">
      <div className="aspect-square w-full bg-panel-sunken" />
      <div className="flex min-h-36 flex-col gap-2 p-2">
        <div className="h-3 w-1/3 rounded-panel bg-panel-sunken" />
        <div className="h-5 w-4/5 rounded-panel bg-panel-sunken" />
        <div className="mt-3 h-6 w-1/4 rounded-panel bg-panel-sunken" />
      </div>
      <div className="min-h-14 bg-band" />
      <div className="min-h-11 bg-action" />
    </div>
  )
}

export default SkeletonProductPreview
