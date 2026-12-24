import Image, { type ImageProps } from "next/image"
import { clsx as clx } from "clsx"
import { coverSizes } from "@lib/util/catalog-image-sizes"
import ProductPhoto from "@modules/products/components/product-photo"

type CardPhotoProps = Omit<ImageProps, "width" | "height" | "fill" | "unoptimized"> & {
  /** True when the thumbnail is a recorded transparent cut-out (product_photo_dimensions names this URL). */
  cutout?: boolean
}

/**
 * Photo of a product card in the original layout (docs/previous-app-ux.md): the studio photo runs edge to edge,
 * cropped to the square frame the way the original store showed it. The sources (1000 px square or 1600 x 1067) are
 * larger than the frame, but a square crop of a 3:2 photo uses only 2/3 of its width, so the image is requested 1.25
 * times as wide as the frame (coverSizes; 370 of 462 thumbnails are square, so the full 1.5 is not worth its weight) to stay sharp on 2x and 3x screens; the optimiser never upscales past the
 * source, so a source smaller than that is simply drawn at its own size. A transparent cut-out is the one
 * exception: it keeps the shared contained, padded frame so no part of the product is cut off (CLAUDE.md,
 * "Product photos"). Fill images keep Next's responsive optimisation.
 */
export default function CardPhoto({ cutout, className, alt, sizes, ...props }: CardPhotoProps) {
  if (cutout) {
    return <ProductPhoto {...props} alt={alt} sizes={sizes} className={clx("p-tile-image-pad", className)} />
  }
  return <Image {...props} alt={alt} sizes={sizes ? coverSizes(sizes) : undefined} fill className={clx("object-cover object-center", className)} />
}
