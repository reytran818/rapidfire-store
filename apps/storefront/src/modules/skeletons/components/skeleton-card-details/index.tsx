const SkeletonCardDetails = () => {
  return (
    <div className="flex flex-col gap-1 my-4 ">
      <div className="min-h-4 bg-panel-sunken rounded-panel w-1/4 animate-pulse mb-1"></div>
      <div className="pt-3 pb-1 block w-full min-h-11 px-4 mt-0 bg-panel-sunken border rounded-btn appearance-none border-hairline animate-pulse" />
    </div>
  )
}

export default SkeletonCardDetails
