import { Metadata } from "next"
import { HttpTypes } from "@medusajs/types"

import OrderOverview from "@modules/account/components/order-overview"
import OrdersPagination from "@modules/account/components/orders-pagination"
import { listOrdersPage } from "@lib/data/orders"
import Divider from "@modules/common/components/divider"
import TransferRequestForm from "@modules/account/components/transfer-request-form"
import { loadOrdersView, parseOrdersPage } from "@lib/util/order-paging"

export const metadata: Metadata = {
  title: "Orders",
  description: "Overview of your previous orders.",
  robots: { index: false, follow: false },
}

type Props = {
  searchParams: Promise<{ page?: string | string[] }>
}

export default async function Orders(props: Props) {
  const { page } = await props.searchParams
  const view = await loadOrdersView<HttpTypes.StoreOrder>(parseOrdersPage(page), listOrdersPage)

  // The parallel login slot owns the signed-out screen at this same address.
  if (view.kind === "signed-out") {
    return null
  }

  return (
    <div className="w-full" data-testid="orders-page-wrapper">
      <div className="mb-8 flex flex-col gap-y-4">
        <h1 className="text-2xl-semi">Orders</h1>
        <p className="text-base-regular">
          View your previous orders and their status. You can also create
          returns or exchanges for your orders if needed.
        </p>
      </div>
      <div>
        {view.kind === "error" ? (
          <div role="alert" data-testid="orders-error">
            <p className="text-base-regular">
              We couldn&apos;t load your orders just now. Refresh the page to try again.
            </p>
          </div>
        ) : (
          <>
            <OrderOverview orders={view.orders} />
            {view.paging.total > 0 && (
              <div className="mt-8">
                <OrdersPagination paging={view.paging} />
              </div>
            )}
          </>
        )}
        <Divider className="mb-8 mt-8" />
        <TransferRequestForm />
      </div>
    </div>
  )
}
