import Image, { type ImageProps } from "next/image"
import { clsx as clx } from "clsx"

type ProductPhotoProps = Omit<ImageProps, "width" | "height" | "fill" | "unoptimized"> & {
  naturalSize?: { width: number; height: number } | null
}

/** Stable theme frame, natural-size cap, and no crop or background on any surface. */
export default function ProductPhoto({ naturalSize, className, style, alt, ...props }: ProductPhotoProps) {
  const photo = (
    <Image
      {...props}
      alt={alt}
      fill
      // Fill requests a width-only optimizer resize, which keeps native small dimensions.
      className={clx("object-scale-down object-center", className)}
      style={{ ...style, objectFit: "scale-down" }}
    />
  )
  return naturalSize ? (
    <div className="absolute inset-0 flex items-center justify-center p-4">
      <div className="relative h-full w-full" style={{ maxWidth: naturalSize.width, maxHeight: naturalSize.height }}>
        {photo}
      </div>
    </div>
  ) : photo
}
