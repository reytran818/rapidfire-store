/** Display order of the top-level categories; unknown handles go last. */
export const CATEGORY_ORDER = [
  "flower",
  "vapes",
  "pre-rolls",
  "extracts",
  "edibles",
  "accessories",
]

export const orderCategories = <T extends { handle: string }>(
  categories: T[]
) =>
  [...categories].sort((a, b) => {
    const ai = CATEGORY_ORDER.indexOf(a.handle)
    const bi = CATEGORY_ORDER.indexOf(b.handle)
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
  })

/** One-line subtitle shown under each category carousel title. */
export const CATEGORY_SUBTITLES: Record<string, string> = {
  flower: "Start with a strain, then compare weights.",
  vapes: "Pod or cartridge? Check what fits your device. Or look for a disposable.",
  "pre-rolls": "Looking for a pack? Check the count.",
  extracts: "Look for the type you know, like wax or live rosin.",
  edibles: "Choose a type first. Gummies, chocolates or drinks?",
  accessories: "Need papers or a battery? Check the size before you add it.",
}
