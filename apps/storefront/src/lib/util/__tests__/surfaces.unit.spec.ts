import fs from "fs"
import path from "path"
import postcss from "postcss"
import ts from "typescript"

// One corner scale, one surface palette and hairline borders for every storefront surface
// (docs/ux-design/README.md "Surfaces"). Every departure is a named exception below, keyed by its
// exact file and selector, with a reason; an exception nothing uses any more fails the suite.

const sourceRoot = path.resolve(__dirname, "../../..")
const TOKEN_FILE = "styles/globals.css"

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(file)
    return /\.(?:[cm]?[jt]sx?|css)$/.test(entry.name) ? [file] : []
  })
}

const radius = /^rounded-(?:(?:[trblse]|[tb][lr]|[se][se])-)?(?:btn|tile|panel|chip|modal)$/
const cssRadius = /^var\(--rf-radius-(?:btn|tile|pill|modal)\)$/
const backgrounds = new Set([
  "canvas", "panel", "panel-raised", "panel-sunken", "band", "transparent",
  // These tokens describe actions, selections, status, scrims and decorative marks.
  "action", "action-fg", "action-hover", "action-pressed", "overlay", "fg", "hairline", "hairline-strong",
  "danger", "indica", "sativa", "cbd", "badge-alum", "badge-deal", "badge-featured",
  "badge-flavors", "badge-limited", "badge-rare",
])
// Background size, position, repeat, attachment, origin and clip utilities place a picture; they are not colours.
const backgroundLayout = /^bg-(?:auto|cover|contain|center|top|bottom|left|right|(?:left|right)-(?:top|bottom)|no-repeat|repeat(?:-x|-y|-round|-space)?|fixed|local|scroll|origin-(?:border|padding|content)|clip-(?:border|padding|content|text)|\[(?:length|position|size):[^\]]+\])$/
const cssBackground = /^(?:transparent|oklch\(var\(--rf-(?:canvas|panel(?:-raised|-sunken)?|band|action|brand|fg|deal)\)(?: \/ [\d.]+)?\))$/
const borderUtility = /^border(?:-[xysetrbl])?(?:-0|-hairline(?:-strong)?)?$|^border-(?:solid|dashed|dotted|double|hidden|none)$/
const divideUtility = /^divide-(?:[xy](?:-0|-reverse)?|hairline(?:-strong)?|solid|dashed|dotted|double|none)$/
const borderProperty = /^border(?:-(?:top|right|bottom|left|block(?:-start|-end)?|inline(?:-start|-end)?))?(?:-(?:width|color))?$/
const radiusProperty = /^border(?:-(?:top|bottom|left|right|start|end)){0,2}-radius$/
const backgroundProperty = /^background(?:-color|-image)?$/
const cssBorderWidth = /^(?:0(?:px|rem)?|1px|0?\.0625rem)$/
const cssBorderColor = /^oklch\(var\(--rf-hairline(?:-strong)?\)(?: \/ var\(--rf-hairline-a\))?\)$/
const cssBorderStyle = /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset|none|hidden)$/
// A mask is a shape (the RF mark is one); a gradient mask is page styling, refused like a gradient background.
const maskProperty = /^(?:-webkit-)?mask(?:-image)?$/
const maskUtility = /^\[(?:-webkit-)?mask(?:-image)?:[^\]]+\]$/
const gradient = /gradient\(/i

function styleValueAllowed(prop: string, value: string): boolean {
  if (maskProperty.test(prop)) return !gradient.test(value)
  if (radiusProperty.test(prop)) return cssRadius.test(value)
  if (backgroundProperty.test(prop)) return cssBackground.test(value)
  if (!borderProperty.test(prop)) return true

  const parts = postcss.list.space(value)
  if (prop.endsWith("-width")) return parts.length > 0 && parts.every((part) => cssBorderWidth.test(part))
  if (prop.endsWith("-color")) return parts.length > 0 && parts.every((part) => cssBorderColor.test(part))
  if (value === "none" || value === "hidden") return true
  const width = parts.find((part) => cssBorderWidth.test(part))
  const hasColor = parts.some((part) => cssBorderColor.test(part))
  return Boolean(width) && (/^0(?:px|rem)?$/.test(width ?? "") || hasColor) &&
    parts.every((part) => cssBorderWidth.test(part) || cssBorderStyle.test(part) || cssBorderColor.test(part))
}

// The palette and corner tokens: every custom property the token file declares at the top level of
// its light and explicit dark blocks, plus the radius scale. Redefining one anywhere else (a CSS rule,
// a JSX style object, a Tailwind arbitrary property, style.setProperty or cssText) changes a surface
// without touching a class name, so it is refused like an off-token class.
const themeRoot = (selector: string) => selector === ":root" || selector === ':root[data-theme="dark"]'

function sharedTokensOf(css: string): Set<string> {
  const tokens = new Set<string>()
  postcss.parse(css).walkDecls((declaration) => {
    const rule = declaration.parent
    if (!declaration.prop.startsWith("--rf-") || rule?.type !== "rule" || !themeRoot((rule as postcss.Rule).selector)) return
    if (rule.parent?.type === "root" || declaration.prop.startsWith("--rf-radius-")) tokens.add(declaration.prop)
  })
  return tokens
}

const sharedTokens = sharedTokensOf(fs.readFileSync(path.join(sourceRoot, TOKEN_FILE), "utf8"))

// Exceptions in use during the repository scan, so a stale one cannot linger and grant permission later.
const usedExceptions = new Set<string>()
function markException(key: string) {
  usedExceptions.add(key)
  return true
}

// The occurrence cap keeps a local exception from granting permission to a new component.
const utilityExceptions: Record<string, Record<string, [number, string]>> = {
  // The original card is owner-locked (DECISIONS.md, the pale-body card): its pale body, photo well,
  // grey sold-out bar and square-cornered stepper stay exactly as approved. Pinned by locked-card.unit.spec.ts.
  "modules/products/components/product-tile/index.tsx": {
    "bg-white": [1, "Approved selected size chip"],
    "bg-band-chip": [2, "Approved inactive size chip and the locked card's grey sold-out bar"],
    "bg-card": [2, "Locked pale card body, behind the card and its back-in-stock request"],
    "bg-card-well": [1, "Locked card photo well"],
    "rounded-none": [1, "Locked card stepper: square corners flush with the card's bottom edge"],
  },
  "modules/products/components/rec-card/index.tsx": {
    "bg-white": [1, "Approved size chip"],
    "bg-band-chip": [1, "The locked card's grey sold-out bar"],
    "bg-card": [1, "Locked pale card body"],
    "bg-card-well": [1, "Locked card photo well"],
    "rounded-none": [1, "Locked card stepper: square corners flush with the card's bottom edge"],
  },
  "modules/products/components/product-detail/index.tsx": {
    "border-2": [1, "Product gallery selection frame is owned by the product page build"],
    "border-fg": [1, "Product gallery selection colour is owned by the product page build"],
    "border-transparent": [1, "Keeps unselected gallery thumbnails aligned"],
  },
  "modules/home/templates/menu.tsx": {
    "bg-brand": [1, "Editorial magenta 'Find your format' band of the home opening, black text at 5:1"],
  },
  "app/[countryCode]/(main)/brands/page.tsx": {
    "border-b-2": [1, "Editorial rule closing the Brand Wall title band"],
    "border-brand": [1, "The Brand Wall title band's closing rule is the brand magenta"],
  },
  "modules/checkout/components/cashapp-payment/index.tsx": {
    "bg-white": [1, "Payment QR scanner contrast"],
  },
  "modules/checkout/components/crypto-payment/index.tsx": {
    "bg-white": [1, "Payment QR scanner contrast"],
  },
  "modules/checkout/components/one-screen/fields.tsx": {
    "border-danger": [1, "A field whose answer is wrong carries the status colour, beside its message"],
  },
  "modules/products/components/product-rail/rail-scroller.tsx": {
    "rounded-full": [2, "Circular icon-only rail arrows and inactive position dots"],
    "bg-gradient-to-r": [1, "Decorative rail fade uses the enclosing surface token"],
    "bg-gradient-to-l": [1, "Decorative rail fade uses the enclosing surface token"],
  },
  "modules/layout/components/age-gate/index.tsx": {
    "rounded-full": [2, "RF logo and its circular backing"],
    "bg-white": [1, "RF logo artwork backing"],
  },
  "modules/layout/components/logo/index.tsx": {
    "rounded-full": [1, "Circular link around the round RF mark (shared header, checkout and footer logo)"],
  },
  "modules/layout/components/header-lead/index.tsx": {
    "rounded-full": [1, "Circular header back icon button"],
  },
  "modules/layout/components/bag-button/index.tsx": {
    "rounded-full": [1, "Circular header cart icon button"],
  },
  "modules/layout/components/account-button/index.tsx": {
    "rounded-full": [1, "Circular header account icon button"],
  },
  "modules/layout/components/search/index.tsx": {
    "rounded-full": [1, "Circular header search icon button"],
  },
  "modules/brands/components/brand-avatar.tsx": {
    "rounded-full": [1, "Brand avatar"],
  },
  "modules/design/components/action-button.tsx": {
    "rounded-full": [1, "Circular progress indicator"],
    "border-2": [1, "Circular progress indicator stroke"],
    "border-current": [1, "Circular progress indicator follows the button text colour"],
    "border-t-transparent": [1, "Open arc of the circular progress indicator"],
  },
  "modules/design/components/panel.tsx": {
    "border-transparent": [2, "Raised and sunken variants reserve the panel's border space"],
  },
  "modules/store/components/catalog-browser/filter-sheet.tsx": {
    "border-b-2": [1, "Selection indicator for the filter sheet tabs"],
    "border-transparent": [1, "Keeps inactive filter sheet tabs aligned"],
  },
  "styles/globals.css .rf-stepper-bounded > button:disabled": {
    "border-2": [1, "Approved bounded stepper: a disabled end becomes a dashed well (Deals quantities)"],
  },
  "styles/original/product.css .rf-product-size": {
    "bg-band-chip": [1, "Approved inactive product size chip from the product page build"],
  },
  'styles/original/product.css .rf-product-size[aria-pressed="true"]': {
    "bg-white": [1, "Approved selected product size chip from the product page build"],
  },
  "styles/original/catalog.css .rf-deals-v2 .rf-deal-v2-variation": {
    "bg-band-chip": [1, "Approved inactive bundle size chip, matching the card chips"],
  },
  'styles/original/catalog.css .rf-deals-v2 .rf-deal-v2-variation[aria-pressed="true"]': {
    "bg-white": [1, "Approved selected bundle size chip, matching the card chips"],
  },
  "styles/original/catalog.css .rf-deals-v2 .rf-deal-v2-card-heading[data-open] .rf-deal-v2-toggle": {
    "bg-band-chip": [1, "Hover fill of the open deal's close control on the black band"],
  },
  'styles/original/catalog.css .rf-deals-v2 .rf-deal-v2-filter-chip[aria-pressed="true"]': {
    "border-fg": [1, "A selected Deals filter chip's border matches its solid fill"],
  },
  "styles/original/catalog.css .rf-deal-decision": {
    "border-t-2": [1, "Existing separator for the sticky deal decision footer"],
  },
  "app/[countryCode]/(main)/affiliates/page.tsx": {
    "border-l-2": [1, "Existing marker for the affiliate availability notice"],
  },
  "app/[countryCode]/(main)/not-found.tsx": {
    "border-t-2": [1, "Decorative rule above the main recovery heading"],
  },
  "app/not-found.tsx": {
    "border-t-2": [1, "Decorative rule above the root recovery heading"],
  },
  "modules/content/content-page.tsx": {
    "border-t-2": [1, "Decorative rule above editorial page headings"],
  },
  "modules/skeletons/templates/skeleton-reading-page/index.tsx": {
    "border-t-2": [1, "Reserves the editorial heading's decorative rule during loading"],
  },
}

// Mask gradients, keyed by file and selector (the element, for a component) with their exact value and a reason.
// Each may be used once in its own file (a component) or on its own selector (a stylesheet).
const maskExceptions: Record<string, [string, string]> = {
  "styles/original/catalog.css .rf-cat-hero-photo": [
    "linear-gradient(to right, transparent, black 12%, black 88%, transparent)",
    "owner 2026-12-11, owner question 83: soft side edges of the category picture where it meets the blurred fill (768px and wider) or the plain black band (phones, and with the fill switched off)",
  ],
  "styles/original/catalog.css .rf-cat-hero-text::before": [
    "linear-gradient(to left, transparent, black 2.5rem)",
    "owner question 83, review round 3 finding 4: soft right edge of the phone text shade, so the shade ends just past the text and the product beside it stays unshaded",
  ],
  "modules/brands/components/brand-banner.tsx [data-brand-banner] img": [
    "[mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]",
    "owner 2026-12-10: brand band side fade so the fitted picture meets the black band without a visible edge",
  ],
}

function maskExceptionFor(scope: string, selector: string | undefined, value: string): string | undefined {
  return Object.keys(maskExceptions).find((key) =>
    maskExceptions[key][0] === value && (selector ? key === scope : key.startsWith(`${scope} `)))
}

function checkUtilities(value: string, file: string, line: number, counts: Map<string, number>, selector?: string): string[] {
  // A variant or important prefix leaves the underlying utility unchanged. Consume
  // bracket values whole so hex, arbitrary CSS properties and nested variants are visible.
  const utilities = value.matchAll(/(?:^|[\s:'"`!])((?:rounded|bg|border|divide)(?:-[\w-]+)?(?:-\[[^\]]+\])?(?:\/(?:\[[^\]]+\]|[\w.-]+))?|\[(?:border(?:-[\w-]+)?|background(?:-color|-image)?|(?:-webkit-)?mask(?:-image)?):[^\]]+\])(?=$|[\s'"`),;}])/g)
  return Array.from(utilities).flatMap((match) => {
    const token = match[1]
    const scope = selector ? `${file} ${selector}` : file
    if (maskUtility.test(token)) {
      if (!gradient.test(token)) return []
      const maskKey = maskExceptionFor(scope, selector, token)
      const maskCount = (counts.get(`mask ${maskKey}`) ?? 0) + 1
      if (maskKey) counts.set(`mask ${maskKey}`, maskCount)
      return maskKey && maskCount === 1 && markException(`mask ${maskKey}`) ? [] : [`${file}:${line} ${token}`]
    }
    const role = token.split("/")[0]
    const background = role.startsWith("bg-") && backgrounds.has(role.slice(3))
    if (radius.test(token) || background || backgroundLayout.test(token) || borderUtility.test(token) || divideUtility.test(token)) return []
    const key = `${scope} ${token}`
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    const exception = utilityExceptions[scope]?.[token]
    return exception && count <= exception[0] && markException(`utility ${key}`) ? [] : [`${file}:${line} ${token}`]
  })
}

// A shared token named in any text: an exact token name (a setProperty key, a computed style key,
// a variable later used as either) or a declaration of one (cssText, a Tailwind arbitrary property,
// an inline <style> block). Reading a token with getPropertyValue is the one permitted use.
function tokenTextIssues(text: string, file: string, line: number): string[] {
  const names = new Set<string>()
  if (sharedTokens.has(text.trim())) names.add(text.trim())
  for (const match of Array.from(text.matchAll(/(?:^|[\s;{"'`\[(])(--[\w-]+)\s*:/g))) {
    if (sharedTokens.has(match[1])) names.add(match[1])
  }
  return Array.from(names, (name) => `${file}:${line} overrides ${name}`)
}

// Main's arcade level 2 (owner decision 60, demo preview only): the editorial bands are black, so
// their text tokens are re-pointed to the band ink inside them. Exact selectors, so nothing else inherits it.
const ARCADE = 'html:has(#main-content[data-rf-arcade="2"]):not(:has([data-rf-arcade-route="1"]))'
const ARCADE_SECTION_HEADING = `${ARCADE} #main-content :is([data-rf-accent="section"]:not(.rf-deal-v2-card-heading[data-open]), .rf-home [data-testid="menu-section"]) > :is(header, div:first-child:has(> :is(h1, h2, h3)))`
const ARCADE_CATALOG_HERO = `${ARCADE} :is(.rf-category-hero, .rf-brand-hero) > div:first-child`
const ARCADE_BRAND_PANEL = `${ARCADE} .rf-brand-hero .bg-panel-raised`
const ARCADE_STORE_HERO = `${ARCADE} .rf-store-hero`

const backgroundExceptions: Record<string, [string[], string]> = {
  "styles/globals.css .rf-header-btn:hover background": [["color-mix(in oklab, var(--rf-header-ink) 14%, transparent)"], "Header artwork hover treatment"],
  'styles/globals.css html:not([data-hero-header="solid"]) body:has([data-home-hero]) .rf-site-header background': [
    ["linear-gradient(to bottom, oklch(0 0 0 / 0.55), oklch(0 0 0 / 0))"], "Header contrast over the home artwork",
  ],
  "styles/globals.css body:has([data-home-hero]) .rf-delivery-strip button:hover background": [["oklch(1 0 0 / 0.14)"], "Header hover over the home artwork"],
  "styles/globals.css .rf-gate-tint background": [["rgb(0 0 0 / var(--rf-gate-tint-a))"], "Photo scrim preserves gate text contrast"],
  "styles/globals.css .skeleton::after background-image": [
    ["linear-gradient( to right, transparent 20%, oklch(var(--rf-hairline-strong) / 0.35) 50%, transparent 80% )"],
    "Decorative loading shimmer uses the hairline token",
  ],
  "styles/globals.css .rf-social--google background": [["#ffffff"], "Provider button brand guidelines"],
  "styles/globals.css .rf-social--google:hover background": [["#f2f2f2"], "Provider button brand guidelines"],
  "styles/globals.css .rf-social--apple background": [["#000000"], "Provider button brand guidelines"],
  "styles/globals.css .rf-social--apple:hover background": [["#1a1a1a"], "Provider button brand guidelines"],
  'styles/globals.css :root[data-theme="dark"] .rf-social--google background': [["#131314"], "Provider button brand guidelines (dark)"],
  'styles/globals.css :root[data-theme="dark"] .rf-social--google:hover background': [["#2a2a2b"], "Provider button brand guidelines (dark)"],
  'styles/globals.css :root[data-theme="dark"] .rf-social--apple background': [["#ffffff"], "Provider button brand guidelines (dark)"],
  'styles/globals.css :root[data-theme="dark"] .rf-social--apple:hover background': [["#e6e6e6"], "Provider button brand guidelines (dark)"],
  "styles/original/shell.css .rf-logo-mark background-color": [
    ["var(--rf-logo-ink)", "LinkText"],
    "The round RF mark is a mask filled with the shared logo ink (pink, white in dark and over the hero; LinkText in forced colours)",
  ],
  'styles/original/catalog.css :root[data-theme="dark"] .rf-brand-card:hover background': [
    ["oklch(var(--rf-band-chip))"], "Approved dark brand tile hover",
  ],
  "styles/original/shell.css .rf-sunset-twinkle background": [["oklch(var(--rf-action-fg))"], "Existing decorative star in the footer artwork"],
  "styles/original/shell.css .rf-sunset-glow background": [
    ["radial-gradient(circle, #d1499b 0%, transparent 70%)"], "Locked footer artwork: soft glow behind the 3D RF sun",
  ],
  "styles/original/shell.css .rf-sunset-sheen background": [
    ["linear-gradient(110deg, transparent 35%, oklch(var(--rf-action-fg) / 0.75) 50%, transparent 65%)"],
    "Locked footer artwork: light sweep across the 3D RF sun",
  ],
  [`styles/globals.css ${ARCADE} .rf-menu-masthead button:hover background`]: [
    ["oklch(var(--rf-band-chip))"], "Arcade menu masthead: hover fill of its buttons on the black band",
  ],
  // One key per shade (review finding 7): the phone shade is admitted only on ::before, the desktop shade only on ::after.
  "styles/original/catalog.css .rf-cat-hero-text::before background": [
    ["linear-gradient(to bottom, oklch(var(--rf-band) / 0) 0, oklch(var(--rf-band) / 0.6) 2rem, oklch(var(--rf-band) / 0.6) 100%)"],
    "owner 2026-12-11, owner question 83: phone band-token shade tied to the category text keeps it AA on its picture",
  ],
  "styles/original/catalog.css .rf-cat-hero-text::after background": [
    ["linear-gradient(to left, oklch(var(--rf-band) / 0) 0, oklch(var(--rf-band) / 0.6) 6rem, oklch(var(--rf-band) / 0.6) 100%)"],
    "owner 2026-12-11, owner question 83: desktop band-token shade from the band's left edge to the category text column",
  ],
  "styles/original/shell.css .rf-sunset-pause:hover background": [
    ["color-mix(in oklab, oklch(var(--rf-band)) 82%, oklch(var(--rf-action-fg)))"], "Existing footer artwork pause hover",
  ],
}

const radiusExceptions: Record<string, [string, string]> = {
  "styles/original/catalog.css .rf-catalog-browser[data-compact] .rf-catalog-filters border-radius": ["0", "Unboxed search toolbar has no panel boundary"],
  'styles/original/product.css [data-testid="product-modal"][data-sheet] border-radius': ["0", "Product build owns the edge-to-edge phone sheet"],
  "modules/account/components/refer/refer.css .rf-invite-steps li::before border-radius": ["50%", "Circular step number on the refer a friend page"],
  "styles/original/shell.css .rf-logo::before border-radius": ["50%", "Circular hover and focus disc behind the round RF mark"],
  "styles/original/shell.css .rf-sunset-twinkle border-radius": ["50%", "Circular decorative footer star"],
  "styles/original/shell.css .rf-sunset-glow border-radius": ["50%", "Locked footer artwork: circular glow behind the 3D RF sun"],
  "styles/original/shell.css .rf-sunset-orb,\n.rf-sunset-halo border-radius": ["50%", "Circular RF logo sun and halo artwork"],
}

const borderExceptions: Record<string, [string[], string]> = {
  "styles/original/shell.css .rf-sunset-pause border": [["1px solid oklch(var(--rf-action-fg) / 0.45)"], "Existing pause control contrast over footer artwork"],
  "styles/original/shell.css .rf-sunset-pause::before border": [["0 solid currentColor"], "Borders draw the existing pause glyph"],
  "styles/original/shell.css .rf-sunset-pause::before border-inline-width": [["0.25rem"], "Borders draw the existing pause glyph"],
  "styles/original/shell.css .rf-sunset-pause:checked::before border-width": [["0.4375rem 0 0.4375rem 0.75rem"], "Borders draw the existing play triangle"],
  "styles/original/shell.css .rf-sunset-pause:checked::before border-color": [["transparent transparent transparent currentColor"], "Borders draw the existing play triangle"],
  "styles/original/shell.css .rf-sunset-pause:checked border-color": [["oklch(var(--rf-action-fg))"], "Existing pause control contrast over footer artwork"],
  "styles/globals.css .rf-social border": [["1px solid transparent"], "Provider buttons inherit the shared 1px boundary geometry"],
  "styles/globals.css .rf-social--google border-color": [["#747775"], "Provider button brand guidelines"],
  "styles/globals.css .rf-social--apple border-color": [["#000000"], "Provider button brand guidelines"],
  'styles/globals.css :root[data-theme="dark"] .rf-social--google border-color': [["#8e918f"], "Provider button brand guidelines (dark)"],
  'styles/globals.css :root[data-theme="dark"] .rf-social--apple border-color': [["#ffffff"], "Provider button brand guidelines (dark)"],
  'styles/globals.css html:not([data-hero-header="solid"]) body:has([data-home-hero]) .rf-site-header .rf-header-bar border-color': [
    ["transparent"], "Header border visually disappears over the hero artwork",
  ],
  "styles/original/catalog.css .rf-filter-dropdown > summary::after border-right": [["1px solid currentColor"], "Dropdown chevron follows the control ink"],
  "styles/original/catalog.css .rf-filter-dropdown > summary::after border-bottom": [["1px solid currentColor"], "Dropdown chevron follows the control ink"],
  "styles/original/catalog.css .rf-deals-v2 .rf-deal-v2-product border-inline-start-width": [["2px"], "Reserves the picked Deals row marker so selection does not shift the row"],
  "styles/original/catalog.css .rf-deals-v2 .rf-deal-v2-product[data-picked] border-inline-start-color": [
    ["oklch(var(--rf-brand))"], "Marks a picked Deals product row",
  ],
}

// Inline style values computed at render time, admitted by their exact file, property and expression text.
// None today: the category band's picture became real <img> elements (owner 2026-12-11).
const expressionExceptions: Record<string, string> = {}

// Rules in the token file that legitimately re-point a shared token for a subtree.
const tokenExceptions: Record<string, [string[], string]> = {
  "styles/globals.css .bg-canvas --rf-rail-surface": [["var(--rf-canvas)"], "Rail fades follow the enclosing surface utility"],
  "styles/globals.css .bg-panel --rf-rail-surface": [["var(--rf-panel)"], "Rail fades follow the enclosing surface utility"],
  "styles/globals.css .bg-panel-raised --rf-rail-surface": [["var(--rf-panel-raised)"], "Rail fades follow the enclosing surface utility"],
  "styles/globals.css .bg-panel-sunken --rf-rail-surface": [["var(--rf-panel-sunken)"], "Rail fades follow the enclosing surface utility"],
  [`styles/globals.css ${ARCADE_SECTION_HEADING} --rf-fg`]: [["var(--rf-action-fg)"], "Arcade section heading band: text in the band ink"],
  [`styles/globals.css ${ARCADE_SECTION_HEADING} --rf-fg-muted`]: [["var(--rf-action-fg)"], "Arcade section heading band: muted text in the band ink"],
  [`styles/globals.css ${ARCADE_SECTION_HEADING} --rf-fg-muted-a`]: [["0.8"], "Arcade section heading band: muted text opacity"],
  [`styles/original/catalog.css ${ARCADE_CATALOG_HERO} --rf-fg-muted`]: [["var(--rf-action-fg)"], "Arcade category and brand masthead band: muted text in the band ink"],
  [`styles/original/catalog.css ${ARCADE_CATALOG_HERO} --rf-fg-muted-a`]: [["0.8"], "Arcade category and brand masthead band: muted text opacity"],
  [`styles/original/catalog.css ${ARCADE_BRAND_PANEL} --rf-fg-muted`]: [["var(--rf-fg)"], "Arcade brand masthead: the raised panel inside the band restores its own text"],
  [`styles/original/catalog.css ${ARCADE_STORE_HERO} --rf-fg-muted`]: [["var(--rf-action-fg)"], "Arcade store masthead band: muted text in the band ink"],
  [`styles/original/catalog.css ${ARCADE_STORE_HERO} --rf-fg-muted-a`]: [["0.8"], "Arcade store masthead band: muted text opacity"],
}

const allExceptionKeys = () => [
  ...Object.entries(utilityExceptions).flatMap(([scope, tokens]) => Object.keys(tokens).map((token) => `utility ${scope} ${token}`)),
  ...Object.keys(backgroundExceptions).map((key) => `background ${key}`),
  ...Object.keys(radiusExceptions).map((key) => `radius ${key}`),
  ...Object.keys(borderExceptions).map((key) => `border ${key}`),
  ...Object.keys(tokenExceptions).map((key) => `token ${key}`),
  ...Object.keys(expressionExceptions).map((key) => `expression ${key}`),
  ...Object.keys(maskExceptions).map((key) => `mask ${key}`),
]

function styleMember(node: ts.Node) {
  if (ts.isPropertyAccessExpression(node)) return { object: node.expression, name: node.name.text }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { object: node.expression, name: node.argumentExpression.text }
  }
}

function isStylePropertyName(node: ts.Node) {
  const { parent } = node
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) {
    return styleMember(parent.expression)?.name === "style"
  }
  if (ts.isCallExpression(parent) && parent.arguments[0] === node) {
    const member = styleMember(parent.expression)
    return member?.name === "setProperty" && styleMember(member.object)?.name === "style"
  }
  return false
}

function isTokenRead(node: ts.Node) {
  const { parent } = node
  return ts.isCallExpression(parent) && parent.arguments[0] === node &&
    styleMember(parent.expression)?.name === "getPropertyValue"
}

function scriptIssues(source: string, file: string, counts: Map<string, number>): string[] {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const issues: string[] = []
  const checkStyle = (prop: string, initializer: ts.Expression, line: number) => {
    const cssProp = prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
    const value = ts.isStringLiteralLike(initializer) ? initializer.text : ""
    const numericWidth = /-width$/.test(cssProp) && ts.isNumericLiteral(initializer) && /^[01]$/.test(initializer.text)
    const shareImage = file === "lib/seo/og-image.ts" && prop === "background" && initializer.getText(parsed) === "SURFACE"
    const expressionKey = `${file} ${prop}: ${initializer.getText(parsed)}`
    const expression = !ts.isStringLiteralLike(initializer) && expressionExceptions[expressionKey] &&
      markException(`expression ${expressionKey}`)
    if (!shareImage && !expression && !numericWidth && !styleValueAllowed(cssProp, value)) {
      issues.push(`${file}:${line} ${prop}: ${initializer.getText(parsed)}`)
    }
  }
  const checkCssText = (initializer: ts.Expression, line: number) => {
    if (!ts.isStringLiteralLike(initializer)) return
    try {
      postcss.parse(`a{${initializer.text}}`).walkDecls(({ prop, value }) => {
        if (!prop.startsWith("--") && !styleValueAllowed(prop, value)) issues.push(`${file}:${line} ${prop}: ${value}`)
      })
    } catch {
      issues.push(`${file}:${line} unreadable cssText`)
    }
  }
  const visit = (node: ts.Node) => {
    const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      if (!isStylePropertyName(node)) issues.push(...checkUtilities(node.text, file, line, counts))
      if (!isTokenRead(node)) issues.push(...tokenTextIssues(node.text, file, line))
    }
    if (ts.isPropertyAssignment(node)) {
      const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
        checkStyle(name.text, node.initializer, line)
        if (name.text === "cssText") checkCssText(node.initializer, line)
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const member = styleMember(node.left)
      if (member && styleMember(member.object)?.name === "style") {
        if (member.name === "cssText") checkCssText(node.right, line)
        else if (!ts.isStringLiteralLike(node.right) || node.right.text !== "") checkStyle(member.name, node.right, line)
      }
    }
    if (ts.isCallExpression(node)) {
      const method = styleMember(node.expression)
      const [prop, value] = node.arguments
      if (method?.name === "setProperty" && styleMember(method.object)?.name === "style" &&
        prop && ts.isStringLiteralLike(prop) && value) checkStyle(prop.text, value, line)
      if (method?.name === "setAttribute" && prop && ts.isStringLiteralLike(prop) && prop.text === "style" && value) {
        checkCssText(value, line)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  return issues
}

function stylesheetIssues(source: string, file: string, counts: Map<string, number>): string[] {
  const issues: string[] = []
  const stylesheet = postcss.parse(source, { from: file })
  stylesheet.walkAtRules("apply", (rule) => {
    const selector = rule.parent?.type === "rule" ? rule.parent.selector : undefined
    const line = rule.source?.start?.line ?? 0
    issues.push(...checkUtilities(rule.params, file, line, counts, selector))
    issues.push(...tokenTextIssues(rule.params, file, line))
  })
  stylesheet.walkDecls((declaration) => {
    const { prop, value, parent } = declaration
    const selector = parent?.type === "rule" ? parent.selector : ""
    const normalized = value.replace(/\s+/g, " ")
    const line = declaration.source?.start?.line

    if (sharedTokens.has(prop)) {
      if (file === TOKEN_FILE && themeRoot(selector)) return
      const key = `${file} ${selector} ${prop}`
      if (tokenExceptions[key]?.[0].includes(normalized) && markException(`token ${key}`)) return
      issues.push(`${file}:${line} overrides ${prop}: ${value}`)
      return
    }
    if (styleValueAllowed(prop, value)) return

    const scope = `${file} ${selector}`
    if (radiusExceptions[`${scope} ${prop}`]?.[0] === value && markException(`radius ${scope} ${prop}`)) return
    if (backgroundExceptions[`${scope} ${prop}`]?.[0].includes(normalized) &&
      markException(`background ${scope} ${prop}`)) return
    if (borderExceptions[`${scope} ${prop}`]?.[0].includes(normalized) && markException(`border ${scope} ${prop}`)) return
    if (maskProperty.test(prop) && maskExceptions[scope]?.[0] === normalized && markException(`mask ${scope}`)) return
    issues.push(`${file}:${line} ${prop}: ${value}`)
  })
  return issues
}

function checkSource(file: string): string[] {
  const source = fs.readFileSync(file, "utf8")
  const relative = path.relative(sourceRoot, file)
  const counts = new Map<string, number>()
  return file.endsWith(".css") ? stylesheetIssues(source, relative, counts) : scriptIssues(source, relative, counts)
}

test("storefront corners, backgrounds, borders and shared tokens use the surface tokens", () => {
  usedExceptions.clear()
  const issues = sourceFiles(sourceRoot).sort().flatMap(checkSource)
  const unused = allExceptionKeys().filter((key) => !usedExceptions.has(key))
  expect(issues).toEqual([])
  // Every exception names a value that still exists, so none can quietly cover a new component.
  expect(unused).toEqual([])
})

test("the guard reads the palette and corner tokens from the token file", () => {
  for (const token of ["--rf-canvas", "--rf-panel", "--rf-panel-raised", "--rf-panel-sunken", "--rf-band",
    "--rf-hairline", "--rf-hairline-strong", "--rf-radius-btn", "--rf-radius-tile", "--rf-radius-modal"]) {
    expect(sharedTokens.has(token)).toBe(true)
  }
})

test("the guard sees variants, arbitrary properties and inline styles", () => {
  const source = `<div
    className={"rounded-b-modal group-data-[open]:!rounded-lg hover:bg-slate-100/80 [background-color:#fff] bg-panel"}
    style={{ borderTopLeftRadius: 10, backgroundColor: "#fff" }}
  />`
  expect(scriptIssues(source, "sample.tsx", new Map())).toEqual([
    "sample.tsx:2 rounded-lg",
    "sample.tsx:2 bg-slate-100/80",
    "sample.tsx:2 [background-color:#fff]",
    "sample.tsx:3 borderTopLeftRadius: 10",
    'sample.tsx:3 backgroundColor: "#fff"',
  ])
})

test("the guard sees off-token border widths and colours in classes and JSX styles", () => {
  const source = `<div
    className="border-4 border-red-500 bg-panel has-[button[disabled]]:!border-s-[3px] [border-inline-end-color:#fff] divide-y-4 divide-red-500 border-t border-hairline-strong"
    style={{ borderInlineStartWidth: 4, borderBottomColor: "red", border: "1px solid oklch(var(--rf-hairline))" }}
  />`
  expect(scriptIssues(source, "sample.tsx", new Map())).toEqual([
    "sample.tsx:2 border-4",
    "sample.tsx:2 border-red-500",
    "sample.tsx:2 border-s-[3px]",
    "sample.tsx:2 [border-inline-end-color:#fff]",
    "sample.tsx:2 divide-y-4",
    "sample.tsx:2 divide-red-500",
    "sample.tsx:3 borderInlineStartWidth: 4",
    'sample.tsx:3 borderBottomColor: "red"',
  ])
})

test("the guard sees direct DOM style assignments, setProperty, cssText and style attributes", () => {
  const source = `element.style.borderRadius = "24px"
element["style"]["borderTopWidth"] = "2px"
element.style.borderColor = "#123"
element.style.setProperty("background-color", "#fff")
element.style.setProperty("border-inline-width", "1px 2px")
element.style.borderRadius = "var(--rf-radius-tile)"
element.style.borderWidth = "1px"
element.style.cssText = "border-radius: 1rem; color: red"
element.setAttribute("style", "background: #fff")
`
  expect(scriptIssues(source, "sample.ts", new Map())).toEqual([
    'sample.ts:1 borderRadius: "24px"',
    'sample.ts:2 borderTopWidth: "2px"',
    'sample.ts:3 borderColor: "#123"',
    'sample.ts:4 background-color: "#fff"',
    'sample.ts:5 border-inline-width: "1px 2px"',
    "sample.ts:8 border-radius: 1rem",
    "sample.ts:9 background: #fff",
  ])
})

test("the guard sees shared-token overrides in JSX style objects on an otherwise tokenised panel", () => {
  // The review's example: the class names are on-token, the inline tokens change the corner and colour.
  const source = `<div
    className="rounded-panel bg-panel"
    style={{ "--rf-radius-tile": "24px", "--rf-panel": "0.7 0.2 30" } as React.CSSProperties}
  />`
  expect(scriptIssues(source, "sample.tsx", new Map())).toEqual([
    "sample.tsx:3 overrides --rf-radius-tile",
    "sample.tsx:3 overrides --rf-panel",
  ])
})

test("the guard sees shared-token overrides through setProperty, cssText, keys and arbitrary utilities", () => {
  const source = `element.style.setProperty("--rf-radius-tile", "24px")
element.style.setProperty("--rf-panel", "0.7 0.2 30")
element.style.cssText = "--rf-band: 0.5 0.2 30"
const key = "--rf-hairline"
const styles = { [\`--rf-canvas\`]: "0.9 0.1 30" }
const panel = <div className="rounded-panel bg-panel [--rf-panel:0.7_0.2_30]" />
const read = getComputedStyle(document.documentElement).getPropertyValue("--rf-panel")
const local = { "--rf-rail-fade": "1", "--rf-logo-ink": "white" }
`
  expect(scriptIssues(source, "sample.tsx", new Map())).toEqual([
    "sample.tsx:1 overrides --rf-radius-tile",
    "sample.tsx:2 overrides --rf-panel",
    "sample.tsx:3 overrides --rf-band",
    "sample.tsx:4 overrides --rf-hairline",
    "sample.tsx:5 overrides --rf-canvas",
    "sample.tsx:6 overrides --rf-panel",
  ])
})

test("the guard sees shared-token redefinitions in stylesheets outside the token file's theme blocks", () => {
  const css = `.unrelated-panel {
  --rf-radius-tile: 24px;
  --rf-panel: 0.7 0.2 30;
  @apply rounded-panel bg-panel [--rf-hairline:0.5_0_0];
}
:root { --rf-canvas: 0.9 0.1 30; }
.component { --rf-logo-ink: white; }`
  expect(stylesheetIssues(css, "styles/original/catalog.css", new Map())).toEqual([
    "styles/original/catalog.css:4 overrides --rf-hairline",
    "styles/original/catalog.css:2 overrides --rf-radius-tile: 24px",
    "styles/original/catalog.css:3 overrides --rf-panel: 0.7 0.2 30",
    "styles/original/catalog.css:6 overrides --rf-canvas: 0.9 0.1 30",
  ])
  // Inside the token file, only the light and explicit dark theme blocks define the tokens.
  expect(stylesheetIssues(`:root { --rf-panel: 1 0 0; }
:root[data-theme="dark"] { --rf-panel: 0.13 0.02 270; }
.stray { --rf-panel: 0.7 0.2 30; }
.bg-panel { --rf-rail-surface: var(--rf-band); }`, TOKEN_FILE, new Map())).toEqual([
    "styles/globals.css:3 overrides --rf-panel: 0.7 0.2 30",
    "styles/globals.css:4 overrides --rf-rail-surface: var(--rf-band)",
  ])
})

test("the guard sees off-token widths and colours in CSS declarations and @apply", () => {
  const source = `.panel {
  @apply border-4 border-red-500;
  border: 2px solid oklch(var(--rf-hairline));
  border-inline-width: 1px 4px;
  border-block-start-color: #123;
  border-bottom: 1px solid red;
  border-top: 1px solid oklch(var(--rf-hairline) / var(--rf-hairline-a));
}`
  expect(stylesheetIssues(source, "sample.css", new Map())).toEqual([
    "sample.css:2 border-4",
    "sample.css:2 border-red-500",
    "sample.css:3 border: 2px solid oklch(var(--rf-hairline))",
    "sample.css:4 border-inline-width: 1px 4px",
    "sample.css:5 border-block-start-color: #123",
    "sample.css:6 border-bottom: 1px solid red",
  ])
})

test("the token file sets dark values only for the explicit dark theme", () => {
  const css = fs.readFileSync(path.join(sourceRoot, TOKEN_FILE), "utf8")
  expect(css).toContain(':root[data-theme="dark"]')
  expect(css).not.toContain("prefers-color-scheme")
})

test("exceptions do not permit the same values on unrelated panels or in other files", () => {
  expect(stylesheetIssues(`.unrelated {
    @apply bg-white bg-band-chip border-2;
    border-radius: 50%;
    border-inline-width: 0.25rem;
    border-inline-start-width: 2px;
    background: color-mix(in oklab, oklch(var(--rf-band)) 72%, oklch(var(--rf-brand)));
    background-color: var(--rf-logo-ink);
  }`, "styles/original/shell.css", new Map())).toHaveLength(8)
  // An approved selector copied into another stylesheet is not approved there.
  expect(stylesheetIssues(`.rf-logo-mark { background-color: var(--rf-logo-ink); }
.rf-logo::before { border-radius: 50%; }
.rf-stepper-bounded > button:disabled { @apply border-2; }`, "styles/original/catalog.css", new Map())).toEqual([
    "styles/original/catalog.css:3 border-2",
    "styles/original/catalog.css:1 background-color: var(--rf-logo-ink)",
    "styles/original/catalog.css:2 border-radius: 50%",
  ])
  // The logo's circle is approved on its own link only.
  expect(scriptIssues(`<a className="rounded-full" />`, "modules/layout/components/nav-new.tsx", new Map()))
    .toEqual(["modules/layout/components/nav-new.tsx:1 rounded-full"])
})

const readSource = (relative: string) => fs.readFileSync(path.join(sourceRoot, relative), "utf8")

test("current main's category, home and Brand Wall heroes pass with only their named exceptions", () => {
  for (const file of ["modules/categories/components/category-hero.tsx", "modules/home/components/home-hero.tsx",
    "modules/home/templates/menu.tsx", "app/[countryCode]/(main)/brands/page.tsx", "app/[countryCode]/(main)/brands/[slug]/page.tsx",
    "modules/brands/components/brand-avatar.tsx"]) {
    expect(scriptIssues(readSource(file), file, new Map())).toEqual([])
  }
})

test("current main's arcade bands pass with only their named exceptions, and nothing else inherits them", () => {
  for (const file of ["styles/globals.css", "styles/original/catalog.css"]) {
    expect(stylesheetIssues(readSource(file), file, new Map())).toEqual([])
  }
  // The same overrides on any other selector, with another value, or in another file are still refused.
  expect(stylesheetIssues(`.rf-panel-new { --rf-fg: var(--rf-action-fg); --rf-fg-muted-a: 0.8; }
${ARCADE_STORE_HERO} { --rf-fg-muted: var(--rf-fg-faint); }
${ARCADE} .rf-menu-masthead button { background: oklch(var(--rf-band-chip)); }`, "styles/original/catalog.css", new Map())).toEqual([
    "styles/original/catalog.css:1 overrides --rf-fg: var(--rf-action-fg)",
    "styles/original/catalog.css:1 overrides --rf-fg-muted-a: 0.8",
    "styles/original/catalog.css:2 overrides --rf-fg-muted: var(--rf-fg-faint)",
    "styles/original/catalog.css:3 background: oklch(var(--rf-band-chip))",
  ])
  expect(stylesheetIssues(`${ARCADE_SECTION_HEADING} { --rf-fg: var(--rf-action-fg); }
${ARCADE} .rf-menu-masthead button:hover { background: oklch(var(--rf-band-chip)); }`, "styles/original/shell.css", new Map())).toEqual([
    "styles/original/shell.css:1 overrides --rf-fg: var(--rf-action-fg)",
    "styles/original/shell.css:2 background: oklch(var(--rf-band-chip))",
  ])
})

test("background placement utilities are not colours, but colours and gradients still are", () => {
  expect(scriptIssues(`<div className="bg-cover bg-center bg-no-repeat bg-left-top bg-[length:50%] bg-[position:10%_20%] bg-panel" />`,
    "sample.tsx", new Map())).toEqual([])
  expect(scriptIssues(`<div className="bg-[#fff] bg-gradient-to-r bg-red-500 bg-[url(/x.png)]" />`, "sample.tsx", new Map())).toEqual([
    "sample.tsx:1 bg-[#fff]",
    "sample.tsx:1 bg-gradient-to-r",
    "sample.tsx:1 bg-red-500",
    "sample.tsx:1 bg-[url(/x.png)]",
  ])
})

test("a computed inline background is refused everywhere now that no expression is admitted", () => {
  // The category band's picture is a pair of <img> elements (owner 2026-12-11); the old CSS-background expression
  // is gone, so the same shape is refused in its former file and anywhere else.
  expect(Object.keys(expressionExceptions)).toEqual([])
  const hero = "modules/categories/components/category-hero.tsx"
  const real = `<div style={{ backgroundImage: photo ? photoBackground(photo) : undefined }} />`
  expect(scriptIssues(real, hero, new Map())).toEqual([`${hero}:1 backgroundImage: photo ? photoBackground(photo) : undefined`])
  expect(scriptIssues(real, "modules/other/banner.tsx", new Map()))
    .toEqual(["modules/other/banner.tsx:1 backgroundImage: photo ? photoBackground(photo) : undefined"])
  expect(scriptIssues(readSource(hero), hero, new Map())).toEqual([])
  // The white edge and magenta band are approved on their own components only.
  expect(scriptIssues(`<a className="border-white bg-brand border-brand" />`, "modules/layout/components/promo.tsx", new Map())).toEqual([
    "modules/layout/components/promo.tsx:1 border-white",
    "modules/layout/components/promo.tsx:1 bg-brand",
    "modules/layout/components/promo.tsx:1 border-brand",
  ])
})

test("an exception whose component no longer uses it is reported as unused", () => {
  usedExceptions.clear()
  const banner = path.join(sourceRoot, BRAND_BANNER)
  sourceFiles(sourceRoot).filter((file) => file !== banner).forEach(checkSource)
  scriptIssues(readSource(BRAND_BANNER).replace("[mask-image:", "[mask-later:"), BRAND_BANNER, new Map())
  const unused = allExceptionKeys().filter((key) => !usedExceptions.has(key))
  expect(unused).toEqual([`mask ${BRAND_BANNER} [data-brand-banner] img`])
})

test("every stylesheet exception is keyed to its exact property: a substituted property is refused", () => {
  const families: Array<[RegExp, string[]]> = [
    [backgroundProperty, ["background", "background-color", "background-image"]],
    [radiusProperty, ["border-radius", "border-top-left-radius", "border-start-end-radius", "border-bottom-right-radius"]],
    [/^border(?:-[a-z]+)*$/, ["border", "border-top", "border-color", "border-width", "border-inline-width", "border-right",
      "border-bottom", "border-inline-start-width", "border-inline-start-color", "border-block-start-color"]],
  ]
  const entries: Array<[string, string, string, string, string[]]> = [] // kind, file, selector, property, values
  const split = (key: string) => {
    const file = key.slice(0, key.indexOf(" "))
    const prop = key.slice(key.lastIndexOf(" ") + 1)
    return [file, key.slice(file.length + 1, key.length - prop.length - 1), prop] as const
  }
  for (const [key, [values]] of Object.entries(backgroundExceptions)) entries.push(["background", ...split(key), values])
  for (const [key, [value]] of Object.entries(radiusExceptions)) entries.push(["radius", ...split(key), [value]])
  for (const [key, [values]] of Object.entries(borderExceptions)) entries.push(["border", ...split(key), values])
  for (const [key, [values]] of Object.entries(tokenExceptions)) entries.push(["token", ...split(key), values])
  expect(entries.length).toBeGreaterThan(40)
  for (const [kind, file, selector, prop, values] of entries) {
    const substitutes = kind === "token"
      ? Array.from(sharedTokens).filter((token) => token !== prop).slice(0, 3)
      : families.find(([family]) => family.test(prop))![1].filter((other) => other !== prop)
    expect(substitutes.length).toBeGreaterThan(0)
    for (const other of substitutes) for (const value of values) {
      usedExceptions.clear()
      const issues = stylesheetIssues(`${selector} { ${other}: ${value}; }`, file, new Map())
      const sibling = `${kind} ${file} ${selector} ${other}`
      // Only an exception approved for the substituted property itself may be consumed, never the original one.
      const expected = allExceptionKeys().includes(sibling) && usedExceptions.has(sibling) ? [sibling] : []
      expect([kind, file, selector, other, value, Array.from(usedExceptions)]).toEqual([kind, file, selector, other, value, expected])
      expect(usedExceptions.has(`${kind} ${file} ${selector} ${prop}`)).toBe(false)
      if (!expected.length && (!styleValueAllowed(other, value) || kind === "token")) expect(issues).toHaveLength(1)
    }
  }
  // The approved menu hover itself still passes on its exact property.
  usedExceptions.clear()
  expect(stylesheetIssues(`${ARCADE} .rf-menu-masthead button:hover { background: oklch(var(--rf-band-chip)); }`,
    "styles/globals.css", new Map())).toEqual([])
  expect(stylesheetIssues(`${ARCADE} .rf-menu-masthead button:hover { background-image: oklch(var(--rf-band-chip)); }`,
    "styles/globals.css", new Map())).toEqual([`styles/globals.css:1 background-image: oklch(var(--rf-band-chip))`])
})

test("the guard sees mask gradients in arbitrary utilities, CSS declarations and inline styles", () => {
  const source = `<div
    className="[mask-image:linear-gradient(to_right,transparent,black)] small:[-webkit-mask-image:radial-gradient(black,transparent)] [mask:url(/a.svg)]"
    style={{ maskImage: "linear-gradient(black, transparent)", WebkitMaskImage: "url(/b.svg)" }}
  />`
  expect(scriptIssues(source, "sample.tsx", new Map())).toEqual([
    "sample.tsx:2 [mask-image:linear-gradient(to_right,transparent,black)]",
    "sample.tsx:2 [-webkit-mask-image:radial-gradient(black,transparent)]",
    'sample.tsx:3 maskImage: "linear-gradient(black, transparent)"',
  ])
  expect(stylesheetIssues(`.fade { mask-image: linear-gradient(to right, transparent, black); }
.mark { mask: url("/brand/x.png") center / contain no-repeat; }
.halo { -webkit-mask: radial-gradient(circle, black, transparent); }`, "styles/original/shell.css", new Map())).toEqual([
    "styles/original/shell.css:1 mask-image: linear-gradient(to right, transparent, black)",
    "styles/original/shell.css:3 -webkit-mask: radial-gradient(circle, black, transparent)",
  ])
})

const BRAND_BANNER = "modules/brands/components/brand-banner.tsx"
const BRAND_FADE = "[mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]"

const CATEGORY_FADE = "linear-gradient(to right, transparent, black 12%, black 88%, transparent)"
const PHONE_SHADE = "linear-gradient(to bottom, oklch(var(--rf-band) / 0) 0, oklch(var(--rf-band) / 0.6) 2rem, oklch(var(--rf-band) / 0.6) 100%)"
const DESKTOP_SHADE = "linear-gradient(to left, oklch(var(--rf-band) / 0) 0, oklch(var(--rf-band) / 0.6) 6rem, oklch(var(--rf-band) / 0.6) 100%)"

test("the admitted mask gradients are the brand band side fade, the category picture fade and the phone shade edge, exact values only", () => {
  expect(Object.keys(maskExceptions)).toEqual([
    "styles/original/catalog.css .rf-cat-hero-photo", "styles/original/catalog.css .rf-cat-hero-text::before",
    `${BRAND_BANNER} [data-brand-banner] img`,
  ])
  // The phone shade's soft edge is admitted on its own pseudo element only.
  expect(stylesheetIssues(`.rf-cat-hero-text::before { mask-image: linear-gradient(to left, transparent, black 2.5rem); }`, "styles/original/catalog.css", new Map())).toEqual([])
  expect(stylesheetIssues(`.rf-cat-hero-text::after { mask-image: linear-gradient(to left, transparent, black 2.5rem); }`, "styles/original/catalog.css", new Map())).not.toEqual([])
  expect(maskExceptions["styles/original/catalog.css .rf-cat-hero-photo"][0]).toBe(CATEGORY_FADE)
  // The category fade is admitted on its own selector only, with its exact value.
  expect(stylesheetIssues(`.rf-cat-hero-photo { mask-image: ${CATEGORY_FADE}; }`, "styles/original/catalog.css", new Map())).toEqual([])
  expect(stylesheetIssues(`.rf-other { mask-image: ${CATEGORY_FADE}; }`, "styles/original/catalog.css", new Map()))
    .toEqual([`styles/original/catalog.css:1 mask-image: ${CATEGORY_FADE}`])
  expect(stylesheetIssues(`.rf-cat-hero-photo { mask-image: linear-gradient(to right, transparent, black); }`, "styles/original/catalog.css", new Map()))
    .toEqual(["styles/original/catalog.css:1 mask-image: linear-gradient(to right, transparent, black)"])
  expect(maskExceptions[`${BRAND_BANNER} [data-brand-banner] img`][0]).toBe(BRAND_FADE)
  // Each category shade passes only on its own pseudo element: neither is admitted on the other's rule.
  const css = "styles/original/catalog.css"
  expect(stylesheetIssues(`.rf-cat-hero-text::before { background: ${PHONE_SHADE}; }`, css, new Map())).toEqual([])
  expect(stylesheetIssues(`.rf-cat-hero-text::after { background: ${DESKTOP_SHADE}; }`, css, new Map())).toEqual([])
  expect(stylesheetIssues(`.rf-cat-hero-text::before { background: ${DESKTOP_SHADE}; }`, css, new Map())).not.toEqual([])
  expect(stylesheetIssues(`.rf-cat-hero-text::after { background: ${PHONE_SHADE}; }`, css, new Map())).not.toEqual([])
  expect(scriptIssues(readSource(BRAND_BANNER), BRAND_BANNER, new Map())).toEqual([])
  // A second mask gradient in the same file, the same fade elsewhere, or another value are refused.
  expect(scriptIssues(`<img className="${BRAND_FADE}" /><img className="${BRAND_FADE}" />`, BRAND_BANNER, new Map()))
    .toEqual([`${BRAND_BANNER}:1 ${BRAND_FADE}`])
  expect(scriptIssues(`<img className="${BRAND_FADE}" />`, "modules/home/components/home-hero.tsx", new Map()))
    .toEqual([`modules/home/components/home-hero.tsx:1 ${BRAND_FADE}`])
  expect(scriptIssues(`<img className="[mask-image:linear-gradient(to_right,transparent,black_20%)]" />`, BRAND_BANNER, new Map()))
    .toEqual([`${BRAND_BANNER}:1 [mask-image:linear-gradient(to_right,transparent,black_20%)]`])
})
