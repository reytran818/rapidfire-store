"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { Table, Text } from "@modules/common/components/ui"
import { updateLineItem } from "@lib/bag/actions"
import { bundleOf } from "@lib/util/bundle-line"
import { useBag } from "@lib/context/bag-context"
import { availableToLine, quantityOptions } from "@lib/util/quantity-options"
import { HttpTypes } from "@medusajs/types"
import CartItemSelect from "@modules/cart/components/cart-item-select"
import ErrorMessage from "@modules/checkout/components/error-message"
import DeleteButton from "@modules/common/components/delete-button"
import LineItemOptions, { lineItemSize } from "@modules/common/components/line-item-options"
import LineItemPrice from "@modules/common/components/line-item-price"
import LineItemUnitPrice from "@modules/common/components/line-item-unit-price"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import RemoveBundleButton from "@modules/deals/components/remove-bundle-button"
import BundleLabel from "@modules/deals/components/bundle-label"
import Spinner from "@modules/common/icons/spinner"
import Thumbnail from "@modules/products/components/thumbnail"
import { useCartUpdating } from "@modules/cart/components/cart-updating"
import { useRouteRefresh } from "@lib/revalidation/route-refresh"
import { useEffect, useRef, useState } from "react"

// How long a saved change may wait for its server cart before the page stops marking totals as updating (the server
// may have adjusted the quantity, so the props never match the choice).
const SETTLE_CAP_MS = 10_000

type ItemProps = {
  item: HttpTypes.StoreCartLineItem
  currencyCode: string
}

const Item = ({ item, currencyCode }: ItemProps) => {
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A deal-bundle line: priced by the server as part of its bundle, so it is removed as a whole, never edited.
  const bundle = bundleOf(item)

  // The quantity the shopper chose, shown while it is saved. `awaiting`: the save succeeded and the page waits for the
  // server cart carrying it; the page totals stay marked "Updating cart" (CartUpdatingRegion) until then.
  const [wanted, setWanted] = useState<number | null>(null)
  const [awaiting, setAwaiting] = useState<number | null>(null)
  const { begin: beginUpdating, end: endUpdating } = useCartUpdating()
  const refreshRoute = useRouteRefresh()
  const shownQuantity = useRef(item.quantity)
  shownQuantity.current = item.quantity

  const requests = useRequestGeneration([item.id])
  useEffect(() => {
    setUpdating(false)
    setWanted(null)
    setAwaiting(null)
  }, [item.id])
  const pending = updating || awaiting !== null
  useEffect(() => {
    if (!pending) return
    beginUpdating(item.id)
    return () => endUpdating(item.id)
  }, [pending, item.id, beginUpdating, endUpdating])
  // The server cart for the saved change has arrived (or never will in that shape): stop marking the totals.
  useEffect(() => {
    if (awaiting === null) return
    if (item.quantity === awaiting) {
      setAwaiting(null)
      setWanted(null)
      return
    }
    const cap = setTimeout(() => {
      setAwaiting(null)
      setWanted(null)
    }, SETTLE_CAP_MS)
    return () => clearTimeout(cap)
  }, [awaiting, item.quantity])

  const changeQuantity = async (quantity: number) => {
    const current = requests.begin()
    setError(null)
    setUpdating(true)
    setWanted(quantity)
    setAwaiting(null)

    try {
      const result = await updateLineItem({
        lineId: item.id,
        quantity,
      })
      if (!current()) return
      if (!result || !result.ok) {
        setWanted(null)
        setError(result ? result.message : "We couldn’t confirm the change. Check your cart before trying again.")
      } else if (shownQuantity.current !== quantity) {
        // Saved, but the page still holds the previous server cart: ask for it again and keep the totals marked.
        setAwaiting(quantity)
        refreshRoute()
      } else {
        setWanted(null)
      }
    } catch {
      if (!current()) return
      setWanted(null)
      setError("We couldn’t confirm the change. Check your cart before trying again.")
    } finally {
      if (current()) setUpdating(false)
    }
  }

  const bag = useBag()
  const stock = item.variant_id ? bag.stockOf(item.variant_id) : undefined
  const maxQuantity = availableToLine(item, bag.lines, stock)
  const size = lineItemSize(item.variant, item.variant_title)
  const label = [item.product_title ?? item.title, size].filter(Boolean).join(", ")

  const removeButton = (
    <DeleteButton
      id={item.id}
      label={`Remove ${label} from cart`}
      data-testid="product-delete-button"
    />
  )

  // The table on a wide screen shows remove first, a phone the quantity; the keyboard follows what is seen.
  const quantityControls = (removeFirst: boolean) => (
    <>
      {bundle && (
        <>
          <div className="flex flex-col items-start gap-1 desktop:w-28">
            <Text className="txt-small text-ui-fg-subtle">Qty {item.quantity}</Text>
            <RemoveBundleButton instanceId={bundle.instance_id} title={bundle.deal_title ?? "Deal"} />
          </div>
        </>
      )}

      {!bundle && (
        <>
          <div className="rf-cart-controls flex flex-wrap items-center gap-2 desktop:w-28 desktop:flex-nowrap">
            {removeFirst && removeButton}
            <CartItemSelect
              aria-label={`Quantity of ${label}`}
              value={wanted ?? item.quantity}
              onChange={(value) => changeQuantity(parseInt(value.target.value))}
              className="w-16 min-h-11 !p-0 desktop:!p-1"
              data-testid="product-select-button"
            >
              {quantityOptions(Math.min(maxQuantity, 10), wanted ?? item.quantity).map((n) => (
                <option value={n} key={n}>
                  {n}
                </option>
              ))}
            </CartItemSelect>
            {!removeFirst && removeButton}
            {pending && <Spinner />}
          </div>
          <ErrorMessage error={error} data-testid="product-error-message" />
        </>
      )}

    </>
  )

  return (
    <Table.Row className="rf-cart-row w-full" data-testid="product-row">
      <Table.Cell className="!pl-0 !pr-2 py-4 w-16 desktop:w-24 desktop:!pr-4">
        <LocalizedClientLink
          href={`/products/${item.product_handle}`}
          aria-label={item.product_title ?? item.title}
          className="flex w-16 desktop:w-24"
        >
          <Thumbnail
            thumbnail={item.thumbnail}
            alt={item.product_title ?? item.title}
            images={item.variant?.product?.images}
            size="square"
            sizes="(min-width: 1024px) 96px, 64px"
          />
        </LocalizedClientLink>
      </Table.Cell>

      <Table.Cell className="min-w-0 !px-2 text-left desktop:!px-4">
        <Text
          className="[overflow-wrap:anywhere] txt-medium-plus text-ui-fg-base"
          data-testid="product-title"
        >
          {item.product_title}
        </Text>
        <LineItemOptions variant={item.variant} data-testid="product-variant" />
        {bundle && <BundleLabel bundle={bundle} />}
        <div className="mt-2 desktop:hidden">{quantityControls(false)}</div>
      </Table.Cell>

      <Table.Cell className="hidden desktop:table-cell">
        {quantityControls(true)}
      </Table.Cell>

      <Table.Cell className="hidden desktop:table-cell">
        <LineItemUnitPrice
          item={item}
          style="tight"
          currencyCode={currencyCode}
        />
      </Table.Cell>

      <Table.Cell className="!pr-0" aria-busy={pending || undefined}>
        <span className="!pr-0">
          <LineItemPrice
            item={item}
            style="tight"
            currencyCode={currencyCode}
          />
        </span>
      </Table.Cell>
    </Table.Row>
  )
}

export default Item
