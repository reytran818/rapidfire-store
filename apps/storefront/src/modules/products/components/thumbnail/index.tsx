import { clx } from "@modules/common/components/ui"
import ProductPhoto from "@modules/products/components/product-photo"
import React from "react"

import PlaceholderImage from "@modules/common/icons/placeholder-image"

type ThumbnailProps = {
  sizes?: string
  alt?: string
  thumbnail?: string | null
  images?: { url?: string; metadata?: Record<string, unknown> | null }[] | null
  size?: "small" | "medium" | "large" | "full" | "square"
  isFeatured?: boolean
  className?: string
  "data-testid"?: string
}

/**
 * Product image on the theme photo surface. Shared by cart, order and account lists, so
 * the props match the Medusa starter's Thumbnail.
 */
const Thumbnail: React.FC<ThumbnailProps> = ({
  thumbnail,
  images,
  sizes,
  alt,
  size = "small",
  isFeatured,
  className,
  "data-testid": dataTestid,
}) => {
  const initialImage = thumbnail || images?.[0]?.url
  const metadataAlt = images?.find((image) => image.url === initialImage)
    ?.metadata?.alt
  const imageAlt =
    alt ?? (typeof metadataAlt === "string" ? metadataAlt : "Product photo")

  return (
    <div
      className={clx(
        "relative w-full overflow-hidden rounded-tile bg-panel-sunken",
        className,
        {
          "aspect-[11/14]": isFeatured,
          "aspect-[9/16]": !isFeatured && size !== "square",
          "aspect-[1/1]": size === "square",
          "w-[180px]": size === "small",
          "w-[290px]": size === "medium",
          "w-[440px]": size === "large",
          "w-full": size === "full",
        },
      )}
      data-testid={dataTestid}
    >
      {initialImage ? (
        <ProductPhoto
          src={initialImage}
          alt={imageAlt}
          className="absolute inset-0 object-center p-1.5"
          draggable={false}
          quality={50}
          sizes={sizes ?? (
            size === "small" ? "180px" : size === "medium" ? "290px" : size === "large" ? "440px" : "96px"
          )}
        />
      ) : (
        <div className="absolute inset-0 flex h-full w-full items-center justify-center text-fg-faint">
          <PlaceholderImage size={size === "small" ? 16 : 24} />
        </div>
      )}
    </div>
  )
}

export default Thumbnail
