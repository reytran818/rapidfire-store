import { HOME_HERO } from "@lib/content/home-hero"
import { getImageProps } from "next/image"

// The age gate's backdrop (the gate keeps its current artwork; the home uses the approved banner, HOME_BANNER).
function heroImages() {
  const common = { alt: HOME_HERO.alt, sizes: "100vw", quality: 70 }
  return {
    mobileAvif: getImageProps({ ...common, src: HOME_HERO.mobileAvifSrc, width: 618, height: 893 }).props,
    desktopAvif: getImageProps({ ...common, src: HOME_HERO.avifSrc, width: 1600, height: 893 }).props,
    mobile: getImageProps({ ...common, src: HOME_HERO.mobileSrc, width: 618, height: 893 }).props,
    desktop: getImageProps({ ...common, src: HOME_HERO.src, width: 1600, height: 893 }).props,
  }
}

/** One art-directed picture: the decorative gate backdrop. */
export default function HeroPicture({ priority = false }: { priority?: boolean }) {
  const { mobileAvif, desktopAvif, mobile, desktop } = heroImages()
  return (
    <picture>
      <source type="image/avif" media="(width < 640px)" srcSet={mobileAvif.srcSet} sizes="100vw" width={618} height={893} />
      <source type="image/avif" media="(width >= 640px)" srcSet={desktopAvif.srcSet} sizes="100vw" width={1600} height={893} />
      <source type="image/webp" media="(width < 640px)" srcSet={mobile.srcSet} sizes="100vw" width={618} height={893} />
      {/* getImageProps keeps viewport resizing and modern format delivery in Next's image optimiser. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img {...desktop} loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} className="absolute inset-0 h-full w-full object-cover object-center" />
    </picture>
  )
}
