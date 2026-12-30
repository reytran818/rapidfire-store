import { UNASSIGNED_READS, roleCan, ROLE_PERMISSIONS } from "../roles"
import { matchRoute, requiredPermissions, ROUTE_POLICIES } from "../route-policy"
import { decideKey, requestKeys } from "./role-matrix"

// Paths whose default Medusa projection carries delivery addresses, customer emails or other personal data.
const PERSONAL_PATHS = [
  "/admin/fulfillments",
  "/admin/fulfillments/ful_01",
  "/admin/promotions",
  "/admin/promotions/promo_01",
  "/admin/promotions/promo_01/rules/buy_rules",
  "/admin/campaigns",
  "/admin/campaigns/camp_01",
  "/admin/price-lists",
  "/admin/price-lists/plist_01",
  // Round 4: a price preference's attribute/value is free (any context key, a customer id or email included).
  "/admin/price-preferences",
  "/admin/price-preferences/ppref_01",
  "/admin/users",
  "/admin/users/user_01",
  "/admin/loyalty/friends",
  "/admin/rewards/settings/friends",
  "/admin/orders",
  "/admin/customers",
  "/admin/notifications",
  "/admin/draft-orders",
  // Access audit round 8: global search (order and customer emails, names, staff emails), the order-stage reports
  // (late order ids open the order on the store API), core families whose projection reaches orders, fulfillments or
  // refunds, and the listing drafts (staff emails).
  "/admin/search",
  "/admin/search/zz",
  "/admin/staff/orders/stages",
  "/admin/staff/order-stages",
  "/admin/shipping-options",
  "/admin/shipping-options/so_01",
  "/admin/shipping-option-types",
  "/admin/fulfillment-sets/fuset_01",
  "/admin/fulfillment-sets/fuset_01/service-zones/serzo_01",
  "/admin/fulfillment-providers",
  "/admin/refund-reasons",
  "/admin/refund-reasons/refr_01",
  "/admin/translations",
  "/admin/translations/entities",
  "/admin/listing-assistant",
  "/admin/listing-assistant/generations",
]


// Access audit round 8 sweep (corrected in round 2 after a review REJECT): the EXACT set of GET routes (every route
// Medusa, the card plugin and this repo register, plus every policy row) a role-less account still reaches. For each,
// every relation the installed query-config, validators and module links allow was checked (not only the defaults)
// for free-form rule, metadata, filter or attribution values that can hold personal data or an id that unlocks it.
// What is guaranteed, and what is not:
//  - products, variants, options, categories, collections, tags, types, sales channels, shipping profiles, inventory
//    items, stock locations, regions, stores: the requested and default field lists are checked against reviewed
//    fields and relations (read-projections.ts). That check bounds the FIELD LIST only, not everything a handler
//    returns (round 4 correction of the round-3 row): the standalone variant list (`GET /admin/product-variants`; there
//    is no standalone variant detail route) remaps an admitted `prices.*` onto `price_set.prices.*` after the check, so
//    its price rules are removed by the response filter below, not by the projection; the category list and detail
//    (`GET /admin/product-categories[/:id]`) attach parent and child categories through `include_ancestors_tree` /
//    `include_descendants_tree` outside the field list (category rows only, no relation to orders or customers). Pricing rules ARE reachable through every family that leads to a price (round 1 missed
//    this: a rule can be customer_id, customer.email or customer.groups.id). The gate filters them for every caller
//    without customers.view, on raw price_rules / price_list_rules rows and on the transformed prices[].rules, to
//    region_id, item_total, is_return and enabled_in_store (price-rule-redaction.ts); a price's price list is not
//    projectable. Reservation rows lose created_by, description, line_item_id, external_id and metadata (role-less).
//    Lab updated_by is stripped without lab.read. NOT guaranteed: free text staff type into catalogue fields (titles,
//    descriptions, metadata, stock location address) is returned as typed; it is staff-authored catalogue data.
//  - currencies, locales, return reasons, tax rates/regions/providers, feature flags: no relation or module link leads
//    to orders, customers, fulfillments, payments or users (tax rows carry a staff id only; tax rate rules name
//    products, product types or shipping options). Price preferences were listed here until round 4: the claim that
//    they hold only region_id or currency_code was wrong. Medusa stores a free attribute/value pair, so a preference can
//    be keyed on a customer id or email; they now need customers.view (route-policy.ts) and are in PERSONAL_PATHS.
//  - views, layouts, property labels: the caller's own and system-default screen layouts and column labels. Saved
//    view ownership is read with fixed fields before the core handler (view-ownership.ts; round 1 missed that core
//    skipped the check when ?fields= omitted user_id); lists filter by the caller in the handler, which overrides any
//    client $or
//  - users/me, staff/me, rbac/me/permissions: the caller's own record and permissions
//  - catalog health, low stock and its digest preview, product stock, restock template, lab data products, vocabulary
//    and template, content feed, also-bought rail, stock-alert waiting counts: catalogue and stock facts, counts only
//  - deals & fees (settings, deals, impact), loyalty settings and summary, rewards settings: settings and aggregate
//    totals (cents and counts, no ids)
// A new entry here means a new reachable read: review it before adding it.
const REVIEWED_ROLE_LESS_READS = [
  "/admin/catalog-health",
  "/admin/catalog-health/history",
  "/admin/catalog-health/products/x_000000000000/image-alt",
  "/admin/collections",
  "/admin/collections/x_000000000000",
  "/admin/collections/zz",
  "/admin/collections/zz/yy",
  "/admin/content",
  "/admin/content/products",
  "/admin/content/products/x_000000000000",
  "/admin/content/zz",
  "/admin/content/zz/yy",
  "/admin/currencies",
  "/admin/currencies/x_000000000000",
  "/admin/currencies/zz",
  "/admin/currencies/zz/yy",
  "/admin/deals-fees",
  "/admin/deals-fees/deals",
  "/admin/deals-fees/deals/x_000000000000",
  "/admin/deals-fees/impact",
  "/admin/deals-fees/settings",
  "/admin/deals-fees/zz",
  "/admin/deals-fees/zz/yy",
  "/admin/feature-flags",
  "/admin/feature-flags/zz",
  "/admin/feature-flags/zz/yy",
  "/admin/inventory-items",
  "/admin/inventory-items/x_000000000000",
  "/admin/inventory-items/x_000000000000/location-levels",
  "/admin/inventory-items/zz",
  "/admin/inventory-items/zz/yy",
  "/admin/inventory-ops/low-stock",
  "/admin/inventory-ops/low-stock/digest",
  "/admin/inventory-ops/products/x_000000000000/stock",
  "/admin/inventory-ops/restock/stock.csv",
  "/admin/lab-data/products",
  "/admin/lab-data/products/x_000000000000",
  "/admin/lab-data/template.csv",
  "/admin/lab-data/vocabulary",
  "/admin/layouts",
  "/admin/layouts/configurations",
  "/admin/layouts/x_000000000000/configuration",
  "/admin/layouts/zz",
  "/admin/layouts/zz/yy",
  "/admin/locales",
  "/admin/locales/x_000000000000",
  "/admin/locales/zz",
  "/admin/locales/zz/yy",
  "/admin/loyalty/settings",
  "/admin/loyalty/summary",
  "/admin/product-categories",
  "/admin/product-categories/x_000000000000",
  "/admin/product-categories/zz",
  "/admin/product-categories/zz/yy",
  "/admin/product-options",
  "/admin/product-options/x_000000000000",
  "/admin/product-options/x_000000000000/values",
  "/admin/product-options/x_000000000000/values/x_000000000000",
  "/admin/product-options/zz",
  "/admin/product-options/zz/yy",
  "/admin/product-tags",
  "/admin/product-tags/x_000000000000",
  "/admin/product-tags/zz",
  "/admin/product-tags/zz/yy",
  "/admin/product-types",
  "/admin/product-types/x_000000000000",
  "/admin/product-types/zz",
  "/admin/product-types/zz/yy",
  "/admin/product-variants",
  "/admin/product-variants/zz",
  "/admin/product-variants/zz/yy",
  "/admin/products",
  "/admin/products/x_000000000000",
  "/admin/products/x_000000000000/options",
  "/admin/products/x_000000000000/variants",
  "/admin/products/x_000000000000/variants/x_000000000000",
  "/admin/products/zz",
  "/admin/products/zz/yy",
  "/admin/property-labels",
  "/admin/property-labels/x_000000000000",
  "/admin/property-labels/zz",
  "/admin/property-labels/zz/yy",
  "/admin/rbac/me/permissions",
  "/admin/regions",
  "/admin/regions/x_000000000000",
  "/admin/regions/zz",
  "/admin/regions/zz/yy",
  "/admin/return-reasons",
  "/admin/return-reasons/x_000000000000",
  "/admin/return-reasons/zz",
  "/admin/return-reasons/zz/yy",
  "/admin/rewards/settings",
  "/admin/rewards/settings/zz",
  "/admin/rewards/settings/zz/yy",
  "/admin/sales-channels",
  "/admin/sales-channels/x_000000000000",
  "/admin/sales-channels/zz",
  "/admin/sales-channels/zz/yy",
  "/admin/shipping-profiles",
  "/admin/shipping-profiles/x_000000000000",
  "/admin/shipping-profiles/zz",
  "/admin/shipping-profiles/zz/yy",
  "/admin/staff/me",
  "/admin/staff/recommendations/also-bought",
  "/admin/stock-alerts",
  "/admin/stock-locations",
  "/admin/stock-locations/x_000000000000",
  "/admin/stock-locations/zz",
  "/admin/stock-locations/zz/yy",
  "/admin/stores",
  "/admin/stores/x_000000000000",
  "/admin/stores/zz",
  "/admin/stores/zz/yy",
  "/admin/tax-providers",
  "/admin/tax-providers/zz",
  "/admin/tax-providers/zz/yy",
  "/admin/tax-rates",
  "/admin/tax-rates/x_000000000000",
  "/admin/tax-rates/zz",
  "/admin/tax-rates/zz/yy",
  "/admin/tax-regions",
  "/admin/tax-regions/x_000000000000",
  "/admin/tax-regions/zz",
  "/admin/tax-regions/zz/yy",
  "/admin/users/me",
  "/admin/views",
  "/admin/views/entities",
  "/admin/views/x_000000000000/columns",
  "/admin/views/x_000000000000/configurations",
  "/admin/views/x_000000000000/configurations/active",
  "/admin/views/x_000000000000/configurations/x_000000000000",
  "/admin/views/zz",
  "/admin/views/zz/yy",
]

describe("a role-less (unassigned) account reads no personal data", () => {
  it("reaches exactly the reviewed GET routes (audit round 8 sweep)", () => {
    const actor = { name: "role-less", role: null, unassigned: "read_only" as const }
    const reached = [...new Set(requestKeys().filter((k) => k.startsWith("GET ") && decideKey(actor, k)).map((k) => k.split(" ")[1]))].sort()
    expect(reached).toEqual([...REVIEWED_ROLE_LESS_READS].sort())
  })

  it.each(PERSONAL_PATHS)("GET %s needs a key the account lacks", (path) => {
    const needed = requiredPermissions(matchRoute("GET", path), null)
    expect(needed.length).toBeGreaterThan(0)
    expect(needed.every((key) => roleCan(null, key, "read_only"))).toBe(false)
  })

  it("every GET policy reachable with admin.read or UNASSIGNED_READS avoids personal-data families", () => {
    const reachable = new Set<string>(["admin.read", ...UNASSIGNED_READS])
    const personal = /^\/admin\/(fulfillments|promotions|campaigns|price-lists|price-preferences|orders|draft-orders|returns|claims|exchanges|order-changes|order-edits|customers|customer-groups|notifications|payments|cashapp|crypto|search|staff\/orders|staff\/order-stages|shipping-options|shipping-option-types|fulfillment-sets|fulfillment-providers|refund-reasons|translations|listing-assistant)(\/|$)/
    const offenders = ROUTE_POLICIES.filter((p) => p.methods.includes("GET") && reachable.has(p.permission as string) && (p.alsoRequires ?? []).every((k) => reachable.has(k)) && personal.test(p.pattern)).map((p) => p.pattern)
    expect(offenders).toEqual([])
  })

  it("a role-less account still reads its own user record", () => {
    const needed = requiredPermissions(matchRoute("GET", "/admin/users/me"), null)
    expect(needed.every((key) => roleCan(null, key, "read_only"))).toBe(true)
  })

  it("support, fulfilment and accountant keep the staff user reads", () => {
    for (const role of ["support", "fulfilment", "accountant", "manager", "owner"] as const) {
      for (const path of ["/admin/users", "/admin/users/user_01"]) {
        const needed = requiredPermissions(matchRoute("GET", path), null)
        expect(needed.every((key) => roleCan(role, key))).toBe(true)
      }
    }
  })

  it("roles that fulfil orders keep the reads they used", () => {
    expect(ROLE_PERMISSIONS.fulfilment).toContain("customers.view")
    expect(roleCan("fulfilment", "customers.view")).toBe(true)
  })
})
