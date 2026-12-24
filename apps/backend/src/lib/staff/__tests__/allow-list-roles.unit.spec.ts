import { allowListCanRequest, isAllowListRole, queryReadsStrainProfile } from "../integration"
import { ROLE_PERMISSIONS, ROLES, roleCan } from "../roles"

const content = (method: string, url: string) => allowListCanRequest("content", method, url)
const integration = (method: string, url: string) => allowListCanRequest("integration", method, url)

describe("the content role", () => {
  it("exists, holds no permission key and so can never pass an ordinary permission check", () => {
    expect(ROLES).toContain("content")
    expect(isAllowListRole("content")).toBe(true)
    expect(ROLE_PERMISSIONS.content).toEqual([])
    expect(roleCan("content", "admin.read", "full")).toBe(false)
    expect(roleCan("content", "admin.write", "full")).toBe(false)
  })

  it.each([
    "/admin/content/products",
    "/admin/content/products?limit=20&offset=20",
    "/admin/content/products/prod_01ABCDEFGH",
    "/admin/catalog-health?flag=no_thumbnail",
    "/admin/inventory-ops/products/prod_01ABCDEFGH/stock",
    "/admin/inventory-ops/low-stock",
    "/admin/users/me",
  ])("reads %s", (url) => {
    expect(content("GET", url)).toBe(true)
  })

  it.each([
    "/admin/orders", "/admin/orders/order_01ABCDEFGH", "/admin/customers", "/admin/payments", "/admin/payment-collections",
    "/admin/uploads", "/admin/exports/orders", "/admin/exports/customers", "/admin/reports/sales", "/admin/packing-list",
    "/admin/loyalty/settings", "/admin/affiliates", "/admin/costs/profit", "/admin/forecasting", "/admin/staff/roles",
    "/admin/email/log", "/admin/abandoned-carts", "/admin/reviews", "/admin/cashapp/payments", "/admin/crypto/staff-actions",
    "/admin/lab-data/import", "/admin/lab-data/coa/extractions", "/admin/listing-assistant/generations",
    "/admin/inventory-ops/movements", "/admin/inventory-ops/restock", "/admin/price-lists", "/admin/promotions",
    // owner-parked pricing rules, the raw lab read (numbers, staff identity) and the raw product read (drafts, metadata)
    "/admin/deals-fees/settings", "/admin/deals-fees/deals", "/admin/deals-fees/deals/deal_01ABCDEFGH",
    "/admin/lab-data/products", "/admin/lab-data/products/prod_01ABCDEFGH",
    "/admin/products", "/admin/products?limit=10&fields=title,handle,*variants", "/admin/products/prod_01ABCDEFGH?fields=title",
    "/admin/api-keys", "/admin/users", "/admin/future-route", "/admin/products/../orders", "/admin/content/products/../../orders",
    "/admin/content/products/prod_1/extra", "/admin/products/prod%5F1", "/admin/products/",
  ])("refuses GET %s", (url) => {
    expect(content("GET", url)).toBe(false)
  })

  it("allows exactly one POST, the dry-run copy check, and nothing else that writes", () => {
    expect(content("POST", "/admin/content/compliance-check")).toBe(true)
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const url of ["/admin/products", "/admin/products/prod_1", "/admin/lab-data/products/prod_1", "/admin/deals-fees/settings", "/admin/content/products", "/admin/uploads", "/admin/orders/order_1/fulfillments"]) {
        expect(content(method, url)).toBe(false)
      }
    }
    for (const method of ["PUT", "PATCH", "DELETE", "HEAD"]) expect(content(method, "/admin/content/compliance-check")).toBe(false)
  })

  it("never hands over the raw strain profile through the product read", () => {
    for (const q of ["fields=*strain_profile", "fields=%2Astrain_profile", "fields=+strain_profile.thc_percentage", "fields=Strain_Profile", "fields=%2553train_profile", "expand=strain_profile", "fields=title&x=strain"]) {
      expect(content("GET", `/admin/products?${q}`)).toBe(false)
      expect(content("GET", `/admin/products/prod_1?${q}`)).toBe(false)
    }
  })
})

describe("queryReadsStrainProfile", () => {
  it("sees the word however it is spelled or escaped", () => {
    expect(queryReadsStrainProfile("fields=*strain_profile")).toBe(true)
    expect(queryReadsStrainProfile("fields=%2astrain_profile.*")).toBe(true)
    expect(queryReadsStrainProfile("fields=STRAIN_PROFILE")).toBe(true)
    expect(queryReadsStrainProfile("fields=%25%32%35strain")).toBe(true)
    expect(queryReadsStrainProfile("fields=title,handle&limit=5")).toBe(false)
    expect(queryReadsStrainProfile("")).toBe(false)
  })
})

describe("the integration role keeps its contract and loses the raw strain profile", () => {
  it("still reads the catalogue contract", () => {
    expect(integration("GET", "/admin/products?fields=*variants,*variants.prices")).toBe(true)
    expect(integration("GET", "/admin/reporting-bridge/totals?start=a&end=b")).toBe(true)
  })

  it("is refused a raw strain-profile read, which would hand over placeholder zeros and unverified potency", () => {
    expect(integration("GET", "/admin/products?fields=*strain_profile")).toBe(false)
    expect(integration("GET", "/admin/products?fields=%2Astrain_profile")).toBe(false)
  })

  it("is still refused everything else", () => {
    expect(integration("GET", "/admin/content/products")).toBe(false)
    expect(integration("GET", "/admin/lab-data/products")).toBe(false)
    expect(integration("POST", "/admin/content/compliance-check")).toBe(false)
    expect(integration("GET", "/admin/products/prod_1")).toBe(false)
  })
})
