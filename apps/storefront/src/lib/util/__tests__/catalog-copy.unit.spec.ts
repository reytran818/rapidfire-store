// Marketing doc section 5 (docs/product-marketing-context.md): no urgency, scarcity or deal wording in the store's own copy.
import { isViewKey, matchesView, SORT_OPTIONS, VIEWS } from "../catalog-filters"

const URGENCY = /deals? while|going fast|grab|before they are gone|last chance|while supplies|limited|only \d+ left|few left|hurry|ends soon/i

describe("catalog view and sort copy", () => {
  it.each(Object.entries(VIEWS))("view %s carries no urgency or scarcity wording", (_key, copy) => {
    expect(`${copy.title} ${copy.subtitle}`).not.toMatch(URGENCY)
  })

  it("names the newest-first sort Newest", () => {
    expect(SORT_OPTIONS.find((o) => o.value === "newest")?.label).toBe("Newest")
  })

  it("keeps the New view titled New", () => {
    expect(VIEWS.new.title).toBe("New")
  })

  it("offers no low-stock view: 'Low stock' is a scarcity hook the doc does not permit (section 5)", () => {
    expect(Object.keys(VIEWS).sort()).toEqual(["new", "sale"])
    expect(isViewKey("low-stock")).toBe(false)
    expect(isViewKey("sale")).toBe(true)
  })

  it("matches the sale and new views only", () => {
    const item = { onSale: true, isNew: false } as Parameters<typeof matchesView>[0]
    expect(matchesView(item, "sale")).toBe(true)
    expect(matchesView(item, "new")).toBe(false)
  })
})
