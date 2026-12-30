import { readdirSync, readFileSync } from "fs"
import { join } from "path"
import postcss, { type AtRule, type Rule } from "postcss"

// The "Add to home screen" card lay over the cart's Checkout button and slid behind the product page's Add to cart bar,
// because it only knew the tab bar. e2e/mobile/notices.spec.ts checks the same in a real browser.
const SRC = join(__dirname, "../../..")
const read = (path: string) => readFileSync(join(SRC, path), "utf8")
const sheets = ["styles", "styles/original"].flatMap((dir) =>
  readdirSync(join(SRC, dir)).filter((name) => name.endsWith(".css")).map((name) => join(dir, name)))

const rules: { selector: string; media: string; props: Record<string, string>; classes: string }[] = []
for (const sheet of sheets) {
  postcss.parse(read(sheet)).walkRules((rule: Rule) => {
    const props: Record<string, string> = {}
    rule.walkDecls((decl) => { props[decl.prop] = decl.value })
    const parent = rule.parent as AtRule | undefined
    let classes = ""
    rule.walkAtRules("apply", (apply) => { classes += ` ${apply.params}` })
    rules.push({ selector: rule.selector, media: parent?.name === "media" ? parent.params : "", props, classes })
  })
}

describe("toasts and notices sit above the bars at the bottom", () => {
  test("one rule places them, above the tabs, the mini-cart and the page's own bar", () => {
    const placed = rules.filter((rule) => /\.rf-shell-notice/.test(rule.selector) && rule.props.bottom)
    expect(placed).toHaveLength(1)
    for (const name of ["offset", "lift", "dock"]) expect(placed[0].props.bottom).toContain(`var(--rf-bottom-${name})`)
    expect(placed[0].media).toBe("")
  })

  test.each([
    "modules/common/components/toast-region/index.tsx",
    "modules/pwa/install-card.tsx",
    "modules/tracking/consent-notice.tsx",
  ])("%s uses that rule and no height of its own", (file) => {
    const source = read(file)
    expect(source).toMatch(/className="rf-shell-notice [^"]*fixed/)
    expect(source).not.toMatch(/\bbottom:|bottom-\[/)
  })

  test("the order minimum is said in the cart, never in the shell, where it moved the page or lay over products (QA F9)", () => {
    expect(read("modules/layout/templates/nav/index.tsx")).not.toMatch(/minimum/i)
    for (const file of ["modules/cart/templates/summary.tsx", "modules/bag/components/bag-modal/index.tsx"]) expect(read(file)).toContain("order minimum.")
  })

  test("every bar that is docked at the bottom says how tall it is, on the same screens", () => {
    const name = (selector: string) => selector.match(/\.[\w-]+(?=(?:\[[^\]]*\])*$)/)?.[0] ?? selector
    // Not bars of a page: the notices themselves, the mini-cart (counted by --rf-bottom-lift), and the older name of the
    // bundle receipt, whose place `.rf-deals-v2 .rf-deal-v2-receipt` decides.
    const other = [".rf-shell-notice", ".rf-mini-cart", ".rf-deal-decision"]
    const bars = rules.filter((rule) => !other.includes(name(rule.selector)) && (
      rule.props.bottom?.includes("var(--rf-bottom-offset)") || (/\b(fixed|sticky)\b/.test(rule.classes) && /\bbottom-0\b/.test(rule.classes))))
    expect(bars.map((bar) => name(bar.selector))).toEqual(
      expect.arrayContaining([".rf-cart-checkout-dock", ".rf-deal-v2-receipt", ".rf-pay-bar", ".rf-product-footer"]))
    const silent = bars.filter((bar) => !rules.some((rule) =>
      rule.selector.startsWith("body:has(") && rule.selector.includes(name(bar.selector)) && rule.media === bar.media && rule.props["--rf-bottom-dock"]))
    expect(silent.map((bar) => `${name(bar.selector)} sets no --rf-bottom-dock`)).toEqual([])
  })

  test("a bar that goes back into the page while a shopper types takes no room", () => {
    const typing = rules.find((rule) => rule.selector === "body:has(.rf-cart-page input:focus)")
    expect(typing?.props["--rf-bottom-dock"]).toBe("0rem")
    // The one-screen checkout: the same two moments that put its bar back into the page.
    const away = rules.find((rule) => rule.props.position === "static" && rule.selector.includes(".rf-pay-bar[data-away]"))
    const room = rules.find((rule) => rule.props["--rf-bottom-dock"] === "0rem" && rule.selector.includes(".rf-pay-bar[data-away]"))
    const moment = (selector: string) => selector.replace(/^body:has\((.*)\)$/, "$1").replace(/ \.rf-pay-bar$/, "").replace(/^\.rf-checkout-page:has\((.*)\)$/, ".rf-checkout-page $1")
    const list = (rule?: { selector: string }) => rule?.selector.split(/,\s*(?=\.rf-|body:)/).map(moment)
    expect(list(away)).toHaveLength(2)
    expect(list(room)).toEqual(list(away))
    expect(room?.media).toBe(away?.media)
  })

  test("a message in an open dialog keeps clear of that dialog's bar, not of the bars of the page behind it", () => {
    expect(rules.find((rule) => rule.selector === ".rf-overlay-messages")).toMatchObject({ media: "", props: {
      "--rf-bottom-offset": "0rem",
      "--rf-bottom-lift": "0rem",
      "--rf-bottom-dock": "max(var(--rf-overlay-bar-measured, 0rem), env(safe-area-inset-bottom, 0px))",
    } })
  })

  test.each([
    ["Checkout", "modules/bag/components/bag-modal/index.tsx", "rf-cart-footer"],
    ["Show results", "modules/store/components/catalog-browser/filter-sheet.tsx", "border-t"],
    ["Save address", "modules/layout/components/delivery-pill/panel.tsx", "p-modal-pad"],
  ])("the bar of the %s sheet is measured", (_name, file, bar) => {
    expect(read(file)).toMatch(new RegExp(`<OverlayBar className="[^"]*\\b${bar}\\b`))
  })

  test("the bar of the product sheet is measured, by the part that only the sheet loads", () => {
    expect(read("modules/products/components/product-detail/index.tsx")).toMatch(/<Bar className="[^"]*\brf-product-sticky\b/)
    expect(read("modules/products/components/product-modal-host/index.tsx")).toMatch(/<ProductDetail\s[^>]*\bBar=\{OverlayBar\}/)
  })

  test("a page ends above a bar that is fixed over it", () => {
    const fixed = rules.filter((rule) => /\bfixed\b/.test(rule.classes) && rule.props.bottom?.includes("var(--rf-bottom-offset)") &&
      ![".rf-shell-notice", ".rf-mini-cart"].includes(rule.selector))
    expect(fixed.map((bar) => bar.selector)).toContain(".rf-cart-checkout-dock")
    for (const bar of fixed) {
      expect(rules.find((rule) => rule.selector === `body:has(${bar.selector})` && rule.media === bar.media)?.props["padding-bottom"])
        .toBe("calc(var(--rf-bottom-offset) + var(--rf-bottom-lift) + var(--rf-bottom-dock))")
    }
  })

  test("the product page measures its bar: a sold-out or reduced size adds a line to it", () => {
    expect(read("modules/products/components/product-detail/index.tsx"))
      .toMatch(/<MeasuredBlock\s+name="--rf-product-bar-measured"\s+className="[^"]*\brf-product-footer\b/)
  })

  test("the checkout measures its bar: the line above the button wraps on a narrow screen", () => {
    expect(read("modules/checkout/components/one-screen/index.tsx"))
      .toMatch(/<MeasuredBlock\s+name="--rf-pay-bar-measured"\s+className="rf-pay-bar"/)
    expect(rules.find((rule) => rule.selector === "body:has(.rf-pay-bar)")?.props["--rf-bottom-dock"]).toContain("var(--rf-pay-bar-measured,")
  })

  test("the page's last line stays reachable under the privacy notice, and the notice's first line on a low screen", () => {
    const source = read("modules/tracking/consent-notice.tsx")
    expect(source).toMatch(
      /paddingBottom = `calc\(var\(--rf-bottom-offset\) \+ var\(--rf-bottom-lift\) \+ var\(--rf-bottom-dock\) \+ \$\{room\}px\)`/)
    expect(source).toContain('className="rf-shell-notice rf-privacy-notice ')
    // There it lies over the page's own bar, also over the product bar, which is above everything else on the page.
    expect(rules.find((rule) => rule.selector === ".rf-shell-notice.rf-privacy-notice")).toMatchObject(
      { media: "(max-width: 767.98px) and (max-height: 30rem)", props: { "--rf-bottom-dock": "0rem", "z-index": "calc(var(--rf-z-pdp-bar) + 1)" } })
  })
})
