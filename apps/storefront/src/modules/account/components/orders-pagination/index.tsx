import { clx } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import type { OrdersPageWindow } from "@lib/util/order-paging"

const ORDERS_PATH = "/account/orders"

const pageHref = (page: number) => (page > 1 ? `${ORDERS_PATH}?page=${page}` : ORDERS_PATH)

const buttonClass =
  "inline-flex min-h-btn-md items-center justify-center rounded-btn border border-hairline-strong bg-panel px-4 font-display text-sm font-bold tracking-tight text-fg hover:bg-panel-raised"

// Unavailable direction: decorative and hidden from assistive tech (the page label says where you are), in muted
// text on the panel with a muted border. No opacity, so no contrast check applies to a faded real control.
const disabledClass =
  "inline-flex min-h-btn-md items-center justify-center rounded-btn border border-hairline bg-transparent px-4 font-display text-sm font-bold tracking-tight text-fg-muted select-none"

/**
 * Previous and Next for the account orders list. Both are real links, so they work without JavaScript and
 * each page can be bookmarked. An unavailable direction is shown as text, not as a link.
 */
const OrdersPagination = ({ paging }: { paging: OrdersPageWindow }) => {
  return (
    <nav
      aria-label="Orders pages"
      className="flex flex-wrap items-center justify-between gap-4"
      data-testid="orders-pagination"
    >
      <p className="text-small-regular text-ui-fg-subtle" data-testid="orders-range">
        {paging.from > 0
          ? `Showing ${paging.from}–${paging.to} of ${paging.total} ${paging.total === 1 ? "order" : "orders"}`
          : "No orders to show"}
      </p>
      {paging.pages > 1 && (
        <div className="flex flex-wrap items-center gap-3">
          {paging.hasPrevious ? (
            <LocalizedClientLink
              href={pageHref(paging.page - 1)}
              className={clx(buttonClass)}
              data-testid="orders-previous"
              rel="prev"
            >
              Previous
            </LocalizedClientLink>
          ) : (
            <span aria-hidden="true" className={disabledClass} data-testid="orders-previous">
              Previous
            </span>
          )}
          <span className="text-small-regular text-ui-fg-base" data-testid="orders-page-label">
            Page {paging.page} of {paging.pages}
          </span>
          {paging.hasNext ? (
            <LocalizedClientLink
              href={pageHref(paging.page + 1)}
              className={clx(buttonClass)}
              data-testid="orders-next"
              rel="next"
            >
              Next
            </LocalizedClientLink>
          ) : (
            <span aria-hidden="true" className={disabledClass} data-testid="orders-next">
              Next
            </span>
          )}
        </div>
      )}
    </nav>
  )
}

export default OrdersPagination
