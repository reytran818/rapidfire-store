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
  flower: "Jars and eighths.",
  vapes: "Cartridges, pods and disposables.",
  "pre-rolls": "Rolled and ready.",
  extracts: "Live rosin, diamonds, wax and more.",
  edibles: "Gummies, chocolates and drinks.",
  accessories: "Papers, batteries and gear.",
}
