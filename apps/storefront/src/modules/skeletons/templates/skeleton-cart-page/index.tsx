import { Table } from "@modules/common/components/ui"

import repeat from "@lib/util/repeat"
import SkeletonCartItem from "@modules/skeletons/components/skeleton-cart-item"
import SkeletonCodeForm from "@modules/skeletons/components/skeleton-code-form"
import SkeletonOrderSummary from "@modules/skeletons/components/skeleton-order-summary"

const SkeletonCartPage = () => {
  return (
    <div className="rf-ux-loading rf-cart-page py-6 desktop:py-12">
      <p className="sr-only" role="status">Loading your cart</p>
      <div className="content-container" aria-hidden="true">
        <div className="grid grid-cols-1 desktop:grid-cols-[minmax(0,1fr)_360px] gap-4 desktop:gap-12">
          <div className="flex min-w-0 flex-col gap-4 desktop:gap-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="h-8 w-60 max-w-full bg-panel-sunken animate-pulse" />
                <div className="h-6 w-48 max-w-full bg-panel-sunken animate-pulse" />
              </div>
              <div>
                <div className="w-14 h-8 bg-panel-sunken animate-pulse" />
              </div>
            </div>
            <div>
              <div className="pb-3 flex items-center">
                <div className="w-20 h-12 bg-panel-sunken animate-pulse" />
              </div>
              <Table>
                <Table.Header className="border-t-0">
                  <Table.Row>
                    <Table.HeaderCell className="!pl-0">
                      <div className="w-10 h-6 bg-panel-sunken animate-pulse" />
                    </Table.HeaderCell>
                    <Table.HeaderCell></Table.HeaderCell>
                    <Table.HeaderCell className="hidden desktop:table-cell">
                      <div className="w-16 h-6 bg-panel-sunken animate-pulse" />
                    </Table.HeaderCell>
                    <Table.HeaderCell className="hidden desktop:table-cell">
                      <div className="w-12 h-6 bg-panel-sunken animate-pulse" />
                    </Table.HeaderCell>
                    <Table.HeaderCell className="!pr-0">
                      <div className="flex justify-end">
                        <div className="w-12 h-6 bg-panel-sunken animate-pulse" />
                      </div>
                    </Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {repeat(4).map((index) => (
                    <SkeletonCartItem key={index} />
                  ))}
                </Table.Body>
              </Table>
            </div>
          </div>
          <div className="rf-cart-summary grid gap-4">
            <div className="h-8 w-32 bg-panel-sunken" />
            <SkeletonCodeForm />
            <SkeletonOrderSummary />
          </div>
        </div>
      </div>
    </div>
  )
}

export default SkeletonCartPage
