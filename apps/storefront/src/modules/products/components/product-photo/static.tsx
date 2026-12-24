import "server-only"

import { clsx as clx } from "clsx"
import { getImgProps } from "next/dist/shared/lib/get-img-props"
import type { ImageConfigComplete } from "next/dist/shared/lib/image-config"
import imageLoader from "next/dist/shared/lib/image-loader"

/** The next/image entry point also registers the client image component. */
export function getProductPhotoAttributes(
  thumbnail: string | null,
  sizing: { width: number; height: number } | { fill: true; sizes: string }
) {
  if (!thumbnail) return null
  try {
    const { props: { src, srcSet, sizes } } = getImgProps({
      src: thumbnail,
      alt: "",
      ...sizing,
    }, {
      defaultLoader: imageLoader,
      // Next's compiler injects the optimizer config into this expression.
      imgConf: process.env.__NEXT_IMAGE_OPTS as unknown as ImageConfigComplete,
    })
    return { sizes, srcSet, src }
  } catch {
    return null
  }
}

/** ProductPhoto's no-upscaling treatment for server-rendered decorative photos. */
export default function StaticProductPhoto({
  attributes,
  className,
  imageClassName,
  priority = false,
}: {
  attributes: NonNullable<ReturnType<typeof getProductPhotoAttributes>>
  className?: string
  imageClassName?: string
  priority?: boolean
}) {
  return (
    <picture className={className}>
      <img
        alt=""
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : undefined}
        decoding="async"
        className={clx("absolute inset-0 size-full object-scale-down object-center", imageClassName)}
        {...attributes}
      />
    </picture>
  )
}
