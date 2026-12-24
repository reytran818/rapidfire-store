import Panel from "@modules/design/components/panel"
import SkeletonOrderConfirmedHeader from "@modules/skeletons/components/skeleton-order-confirmed-header"
import SkeletonOrderInformation from "@modules/skeletons/components/skeleton-order-information"
import SkeletonOrderItems from "@modules/skeletons/components/skeleton-order-items"

const SkeletonOrderConfirmed = () => {
  return (
    <div className="original-order min-h-[calc(100vh-4rem)]">
      <p className="sr-only" role="status">Loading your order</p>
      <div aria-hidden="true">
        <div className="rf-order-masthead rf-editorial-masthead">
          <div className="content-container py-8 desktop:py-12">
            <SkeletonOrderConfirmedHeader />
          </div>
        </div>
        <div className="content-container rf-order-layout py-8 desktop:py-12">
          <Panel className="p-4 small:p-6">
            <SkeletonOrderInformation />
          </Panel>
          <div className="original-order-sheet rf-order-receipt">
            <SkeletonOrderItems />
          </div>
        </div>
      </div>
    </div>
  )
}

export default SkeletonOrderConfirmed
