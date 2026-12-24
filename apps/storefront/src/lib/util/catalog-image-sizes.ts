// Match the rail tile widths (--rf-tile-w in globals.css: 192 below 576, 200 below 768, 216 from 768) and responsive grids.
export const RAIL_IMAGE_SIZES = "(max-width: 575px) 192px, (max-width: 767px) 200px, 216px"
export const CATALOG_IMAGE_SIZES = "(max-width: 575px) calc(50vw - 24px), (max-width: 767px) calc((100vw - 64px) / 3), (max-width: 991px) calc(50vw - 211px), (max-width: 1173px) calc((100vw - 438px) / 3), (max-width: 1369px) calc((100vw - 454px) / 4), (max-width: 1439px) calc((100vw - 470px) / 5), 194px"
export const SEARCH_IMAGE_SIZES = "(max-width: 575px) calc(50vw - 24px), (max-width: 767px) calc((100vw - 64px) / 3), (max-width: 991px) calc((100vw - 80px) / 4), (max-width: 1439px) calc((100vw - 112px) / 6), 222px"

/** 370 of 462 thumbnails are square and need 1.0, the 3:2 ones need 1.5, and the payload does not say which is which. The
 * optimiser serves only the fixed widths in next.config.js. For a 192 px card 1.25 serves the same width as 1.5 on a 2x
 * screen (640) and one step lower on a 3x screen (828 instead of 1080). For a 216 px card it is one step lower on both
 * (640 instead of 828 on 2x, 828 instead of 1080 on 3x). Against the exact 3:2 width the widest shortfall is about 15 percent
 * for a 216 px card on 3x (828 against 972), 4 percent for a 192 px card on 3x (828 against 864), and 1 percent on 2x (640
 * against 648). */
const COVER_FACTOR = 1.25

/**
 * `sizes` for a photo that is cropped to fill its box (object-cover). The studio photos are 3:2 or square, and a
 * square crop of a 3:2 photo shows only 2/3 of its width, so the image must be fetched up to 1.5 times as wide as the
 * box for the crop to be as sharp as the screen allows (see COVER_FACTOR for the figure used). Every entry's length is multiplied; conditions are kept.
 */
export const coverSizes = (sizes: string, factor = COVER_FACTOR) =>
  sizes
    .split(/,\s+(?=\(|\d|calc)/)
    .map((entry) => {
      const match = entry.match(/^(\(.*?\))\s+(.+)$/)
      return match ? `${match[1]} calc(${factor} * ${match[2]})` : `calc(${factor} * ${entry})`
    })
    .join(", ")
