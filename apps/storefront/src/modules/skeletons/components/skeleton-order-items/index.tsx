const SkeletonOrderItems = () => {
  return (
    <div className="flex flex-col gap-y-4 py-10 border-y border-hairline">
      <div className="grid grid-cols-[4rem_1fr] gap-x-4">
        <div className="w-full aspect-[29/34] bg-panel-raised"></div>
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-y-2">
            <div className="w-full max-w-48 min-h-6 bg-panel-raised"></div>
            <div className="w-24 min-h-4 bg-panel-raised"></div>
            <div className="w-32 min-h-4 bg-panel-raised"></div>
          </div>
          <div className="w-32 min-h-6 bg-panel-raised"></div>
        </div>
      </div>

      <div className="grid grid-cols-[4rem_1fr] gap-x-4">
        <div className="w-full aspect-[29/34] bg-panel-raised"></div>
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-y-2">
            <div className="w-full max-w-48 min-h-6 bg-panel-raised"></div>
            <div className="w-24 min-h-4 bg-panel-raised"></div>
            <div className="w-32 min-h-4 bg-panel-raised"></div>
          </div>
          <div className="w-32 min-h-6 bg-panel-raised"></div>
        </div>
      </div>

      <div className="grid grid-cols-[4rem_1fr] gap-x-4">
        <div className="w-full aspect-[29/34] bg-panel-raised"></div>
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-y-2">
            <div className="w-full max-w-48 min-h-6 bg-panel-raised"></div>
            <div className="w-24 min-h-4 bg-panel-raised"></div>
            <div className="w-32 min-h-4 bg-panel-raised"></div>
          </div>
          <div className="w-32 min-h-6 bg-panel-raised"></div>
        </div>
      </div>
    </div>
  )
}

export default SkeletonOrderItems
