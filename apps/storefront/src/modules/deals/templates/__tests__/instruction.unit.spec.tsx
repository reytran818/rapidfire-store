import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import DealsTemplate from "../index"
import type { DealView } from "@lib/data/deals"

jest.mock("@modules/products/components/product-photo/static", () => ({ __esModule: true, default: () => null, getProductPhotoAttributes: jest.fn() }))

jest.mock("@modules/deals/components/deal-card", () => ({ __esModule: true, default: ({ details }: { details: React.ReactNode }) => details }))
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: ({ children, href }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href}>{children}</a> }))

it("keeps a short link to the menu when no bundles are live", () => {
  const html = renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[]} leadPhotos={[]} />)
  expect(html).toContain("No bundles right now. Shop items on their own.")
  expect(html).toContain('<a href="/store">Shop now</a>')
})

it("shows one selection instruction and the actual per-strain limit", () => {
  const deal = { id: "bundle", title: "Build your own", description: "Select eight eighths or four quarters.", max_per_strain: 2, category_handles: ["flower"], variations: [
    { index: 0, category_handle: "flower", total_units: 8, unit_label: "1/8 oz" },
    { index: 1, category_handle: "flower", total_units: 4, unit_label: "1/4 oz" },
  ] } as DealView
  const html = renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[deal]} leadPhotos={[]} />)
  expect(html).toContain("Choose 8 × 1/8 oz or 4 × 1/4 oz.")
  expect(html).toContain("Up to 2 per strain")
  expect(html).not.toContain(deal.description)
})

const bundle = {
  id: "bundle", title: "Build your own", max_per_strain: 2, category_handles: ["flower"],
  variations: [
    { index: 0, category_handle: "flower", total_units: 8, unit_label: "1/8 oz" },
    { index: 1, category_handle: "flower", total_units: 4, unit_label: "1/4 oz" },
  ],
} as DealView

it.each([
  ["flower", 1, "Choose 1 flower item, 1 g each."],
  ["extracts", 1, "Choose 1 extract, 1 g each."],
  ["extracts", 3, "Choose 3 extracts, 1 g each."],
  ["accessories", 1, "Choose 1 item, 1 g each."],
] as const)("names the count and unit for %s with %s selection(s)", (category, count, expected) => {
  const deal = { ...bundle, variations: [{ index: 0, category_handle: category, total_units: count, unit_label: "1 g" }] } as DealView
  expect(renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[deal]} leadPhotos={[]} />)).toContain(expected)
})

it.each([
  "Choose products from the listed flower categories.",
  "Pick 8 eighths or 4 quarters. Each selection stays individually packaged.",
  "Select eight eighths or four quarters from the eligible products below.",
])("preserves saved copy that adds information: %s", (description) => {
  const html = renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[{ ...bundle, description }]} leadPhotos={[]} />)
  expect(html).toContain(description)
  expect(html).toContain("Choose 8 × 1/8 oz or 4 × 1/4 oz.")
})

it.each(["Pick 8 eighths or 4 quarters.", "  SELECT eight eighths OR four quarters!  "])("renders a redundant instruction once: %s", (description) => {
  const html = renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[{ ...bundle, description }]} leadPhotos={[]} />)
  expect(html.match(/Choose 8 × 1\/8 oz or 4 × 1\/4 oz\./g)).toHaveLength(1)
  expect(html).not.toContain("rf-deal-v2-description text-prose")
})

it.each([
  { description: "Pick 3 extracts, 1g each", category_handles: ["extracts"], variations: [{ index: 0, category_handle: "extracts", total_units: 3, unit_label: "1 g" }] },
  { description: "Select seven extracts, 1 g each.", category_handles: ["extracts"], variations: [{ index: 0, category_handle: "extracts", total_units: 7, unit_label: "1 g" }] },
  { description: "Pick 5 edibles or pre-rolls", category_handles: ["edibles", "pre-rolls"], variations: [{ index: 0, total_units: 5, unit_label: "1 unit" }] },
  { description: "Choose 4 flower items, 1 oz each.", category_handles: ["flower"], variations: [{ index: 0, category_handle: "flower", total_units: 4, unit_label: "1 oz" }] },
])("suppresses equivalent saved selection formats: $description", (saved) => {
  const html = renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[{ ...bundle, ...saved } as DealView]} leadPhotos={[]} />)
  expect(html).not.toContain("rf-deal-v2-description text-prose")
})

it.each([
  "Pick 3 extracts, 1g each. Each selection stays individually packaged.",
  "Pick 3 extracts, 1g each, from the listed brands.",
])("preserves extra information after a selection instruction: %s", (description) => {
  const deal = { ...bundle, description, category_handles: ["extracts"], variations: [{ index: 0, category_handle: "extracts", total_units: 3, unit_label: "1 g" }] } as DealView
  const html = renderToStaticMarkup(<DealsTemplate countryCode="us" deals={[deal]} leadPhotos={[]} />)
  expect(html).toContain(description)
})
