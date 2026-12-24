import { isCertificateBackedLab, photoStatus, sizeHasPrice, sizeIsStocked, type SizeStock } from "../../catalog-health/rules"

// What staff must still do before a draft product made by the listing
// assistant can be published. Shown on the product page; publishing itself
// stays the normal manual status change in the Medusa admin. Pure.

export type ChecklistInput = {
  status: string
  description: string | null
  // The product thumbnail (the first photo) and how many gallery photos have no alt text.
  thumbnail: string | null
  images: Array<{ alt: string | null }>
  // The base USD price (no price list) and the stock state of each size: the rules in lib/catalog-health/rules.
  variants: Array<{ title: string; usd_price: number | null; stock: SizeStock }>
  lab: {
    thc_percentage: number | null
    cbd_percentage: number | null
    thc_mg_per_unit: number | null
    thc_mg_total: number | null
    cbd_mg_per_unit?: number | null
    cbd_mg_total?: number | null
    coa_url: string | null
    lab_tested_at: string | Date | null
    data_source: string | null
  } | null
  brand: string | null
  category_count: number
  /** In the store's sales channel; null when unknown (never blocks). */
  in_sales_channel: boolean | null
  // A certificate reading was applied to this product (a coa_extraction row with status "applied").
  coa_applied: boolean
  warnings: { count: number; reviewed: boolean }
  // Category does not carry lab data (accessories).
  lab_applicable: boolean
}

export type ChecklistLink = { label: string; href: string }

export type ChecklistItem = {
  key: "photo" | "brand" | "category" | "sales_channel" | "prices" | "stock" | "lab_data" | "warnings" | "description" | "publish"
  label: string
  done: boolean
  detail: string
  // Where the step is done. Drafts carry no prices and no stock, and those live on other pages (and other roles).
  link?: ChecklistLink
}

// Where the price and stock steps are done (the admin paths; no permission is granted by a link).
export const PRICING_LINK: ChecklistLink = { label: "Open Pricing", href: "/app/price-lists" }
export const ALT_TEXT_HINT = "Describe each photo in the Photo descriptions panel on this page."
export const RESTOCK_LINK: ChecklistLink = { label: "Open Restock by file", href: "/app/restock" }

/**
 * True only for lab data the certificate backs, with a potency number on file (the shared rule in
 * lib/catalog-health/rules). A bare link, or numbers typed by hand or imported in bulk, are not proof.
 */
export function hasLabData(lab: ChecklistInput["lab"], coaApplied = false): boolean {
  if (!lab) return false
  return isCertificateBackedLab(
    {
      thc_percentage: lab.thc_percentage,
      thc_mg_per_unit: lab.thc_mg_per_unit,
      thc_mg_total: lab.thc_mg_total,
      cbd_percentage: lab.cbd_percentage,
      cbd_mg_per_unit: lab.cbd_mg_per_unit,
      cbd_mg_total: lab.cbd_mg_total,
      coa_url: lab.coa_url,
      lab_tested_at: lab.lab_tested_at,
      data_source: lab.data_source,
    } as never,
    coaApplied
  )
}

export function buildChecklist(input: ChecklistInput): ChecklistItem[] {
  const missingPrice = input.variants.filter((v) => !sizeHasPrice(v.usd_price))
  // Every size (or the pool every size draws on) must have stock: one stocked size does not make the product sellable.
  const unstocked = input.variants.filter((v) => !sizeIsStocked(v.stock))
  const poolShort = input.variants.filter((v) => v.stock === "short")
  const noLevel = input.variants.filter((v) => v.stock === "no_level")
  const labDone = hasLabData(input.lab, input.coa_applied)
  const photo = photoStatus(input)
  const items: ChecklistItem[] = [
    {
      key: "photo",
      label: "Product photo set",
      done: photo.done,
      detail: !photo.has_thumbnail
        ? "No thumbnail yet. Add a photo on this page."
        : photo.images_without_alt > 0
          ? `${photo.images_without_alt} photo${photo.images_without_alt === 1 ? " has" : "s have"} no alt text. ${ALT_TEXT_HINT}`
          : "Done.",
    },
    {
      key: "brand",
      label: "Brand set",
      done: Boolean(input.brand?.trim()),
      detail: input.brand?.trim() ? "Done." : "No brand yet. Set it on the Lab data page or in the strain profile.",
    },
    {
      key: "category",
      label: "Category set",
      done: input.category_count > 0,
      detail: input.category_count > 0 ? "Done." : "No category yet. Choose one on this page.",
    },
    {
      key: "sales_channel",
      label: "Listed in the store's sales channel",
      done: input.in_sales_channel !== false,
      detail: input.in_sales_channel === false ? "Not listed in the store's sales channel, so shoppers would never see it. Add it on this page." : "Done.",
    },
    {
      key: "prices",
      label: "Set a price for every size",
      done: input.variants.length > 0 && missingPrice.length === 0,
      detail: missingPrice.length
        ? `No USD price yet: ${missingPrice.map((v) => v.title).join(", ")}. Prices are set in Pricing by someone who may edit prices.`
        : "Every size has a price.",
      link: PRICING_LINK,
    },
    {
      key: "stock",
      label: "Enter stock at Rapidfire Warehouse for every size",
      done: input.variants.length > 0 && unstocked.length === 0,
      detail:
        input.variants.length === 0
          ? "No sizes yet."
          : unstocked.length === 0
            ? "Every size has stock."
            : `No stock yet: ${unstocked.map((v) => v.title).join(", ")}${noLevel.length ? ` (${noLevel.length === unstocked.length ? "no stock level at all" : `${noLevel.length} with no stock level`})` : ""}. Enter it with Restock by file.${poolShort.length ? ` Shared stock is too small for: ${poolShort.map((v) => v.title).join(", ")}.` : ""}`,
      link: RESTOCK_LINK,
    },
    {
      key: "lab_data",
      label: "Add lab data from the certificate (COA)",
      done: !input.lab_applicable || labDone,
      detail: !input.lab_applicable
        ? "Not needed for this category."
        : labDone
          ? "Lab data backed by a certificate."
          : "No certificate-backed lab data yet. A link alone, or numbers typed by hand or uploaded in bulk, do not count; read the COA on the Lab data page. Package-label potency is never used.",
    },
    {
      key: "warnings",
      label: "Review the photo compliance warnings",
      done: input.warnings.count === 0 || input.warnings.reviewed,
      detail:
        input.warnings.count === 0
          ? "No warnings."
          : input.warnings.reviewed
            ? "Reviewed."
            : `${input.warnings.count} warning${input.warnings.count === 1 ? "" : "s"} to review (share with counsel if needed).`,
    },
    {
      key: "description",
      label: "Description written",
      done: Boolean(input.description?.trim()),
      detail: input.description?.trim() ? "Done." : "No description.",
    },
  ]
  const ready = items.every((i) => i.done)
  items.push({
    key: "publish",
    label: "Publish",
    done: input.status === "published",
    detail:
      input.status === "published"
        ? "Published."
        : ready
          ? "Ready: change the status to Published on this page when you are satisfied."
          : "Finish the items above first. Publishing is always a manual step.",
  })
  return items
}
