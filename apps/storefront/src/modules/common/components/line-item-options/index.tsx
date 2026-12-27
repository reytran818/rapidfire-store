import { metaValue, sizeLabel } from "@lib/util/size-label"
import { HttpTypes } from "@medusajs/types"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"

type LineItemOptionsProps = {
  variant: HttpTypes.StoreProductVariant | undefined
  "data-testid"?: string
  "data-value"?: HttpTypes.StoreProductVariant
}

export function lineItemSize(variant: LineItemOptionsProps["variant"], fallback?: string | null) {
  return sizeLabel({
    title: variant?.title ?? fallback,
    denomination: metaValue(variant?.metadata, "denomination"),
    unit: String(metaValue(variant?.product?.metadata, "unit") ?? ""),
  })
}

const LineItemOptions = ({
  variant,
  "data-testid": dataTestid,
  "data-value": dataValue,
}: LineItemOptionsProps) => {
  return (
    <p
      data-testid={dataTestid}
      data-value={dataValue}
      className={`${SIZE_LABEL_CLASS} inline-block w-full overflow-hidden text-ellipsis text-ui-fg-subtle`}
    >
      Size: {lineItemSize(variant)}
    </p>
  )
}

export default LineItemOptions
