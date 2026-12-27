import { readFileSync } from "fs"
import { join } from "path"

const SRC = join(__dirname, "../../..")
const read = (path: string) => readFileSync(join(SRC, path), "utf8")

describe("phone app shell (docs/ux-design/app-shell.md)", () => {
  it("no longer mounts the floating View cart bar (owner question 57, decided A): the badged Cart tab is the signal", () => {
    const layout = read("app/[countryCode]/(main)/layout.tsx")
    expect(layout).not.toMatch(/MobileCheckoutBar|mobile-checkout-bar/)
    expect(layout).toMatch(/<TabBar \/>/)
  })

  it("keeps one address sheet: the phone chip opens it without rendering a second dialog", () => {
    const nav = read("modules/layout/templates/nav/index.tsx")
    expect(nav.match(/<DeliveryPill\b/g)).toHaveLength(2)
    expect(nav).toMatch(/<DeliveryPill panel=\{false\}/)
    // The strip that owns the sheet is never display:none (a hidden ancestor would hide the sheet too).
    expect(nav).not.toMatch(/rf-delivery-strip[^"]*hidden/)
    const css = read("styles/original/shell.css")
    expect(css).toMatch(/\.rf-delivery-strip,\s*\.rf-delivery-strip > div \{\s*display: contents;/)
  })

  it("explains device storage and rules out a delivery coverage check (owner question 58, decided A)", () => {
    const panel = read("modules/layout/components/delivery-pill/panel.tsx")
    expect(panel).toMatch(/Save a ZIP code or address on this device\. This won’t check if we deliver there/)
    const pill = read("modules/layout/components/delivery-pill/index.tsx")
    expect(pill).toContain('aria-label={saved ? `${saved}, change address` : "Add address"}')
    expect(pill).toContain('{saved || "Add address"}')
    expect(panel).not.toMatch(/show what we can deliver/)
  })

  it("sizes the phone hero to the first screen between the measured top bar and the tab bar", () => {
    const css = read("styles/original/shell.css")
    const phone = css.slice(css.indexOf("/* Phone app shell"), css.indexOf("/* End phone app shell */"))
    expect(phone).toMatch(/100svh - var\(--rf-header-measured/)
    expect(phone).toMatch(/- var\(--rf-bottom-offset\)/)
    expect(phone).toMatch(/object-fit: contain;\s*object-position: 50% 0;/)
    // One grid cell: copy on the picture's bottom edge, growing the cell at enlarged text instead of clipping.
    expect(phone).toMatch(/\.rf-home-banner-art,\s*\.rf-home-banner-copy \{\s*grid-area: 1 \/ 1;/)
    expect(phone).toMatch(/\.rf-home-banner-copy \{\s*position: relative;\s*align-self: end;/)
  })
})
