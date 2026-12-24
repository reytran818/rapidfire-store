import { metaValue, sizeLabel } from "@lib/util/size-label"
import { HttpTypes } from "@medusajs/types"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"

type LineItemOptionsProps = {
  variant: HttpTypes.StoreProductVariant | undefined
  "data-testid"?: string
  "data-value"?: HttpTypes.StoreProductVariant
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
      Size: {sizeLabel({
        title: variant?.title,
        denomination: metaValue(variant?.metadata, "denomination"),
        unit: String(metaValue(variant?.product?.metadata, "unit") ?? ""),
      })}
    </p>
  )
}

export default LineItemOptions
