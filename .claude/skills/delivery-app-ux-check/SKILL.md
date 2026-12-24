---
name: delivery-app-ux-check
description: Use to judge a storefront change (or the whole shopper journey) against the delivery-app standard Rapid Fire is built to - structure, tap economy, native-app feel, honest states, performance and accessibility - using the structure spec and design brief without borrowing any third-party branding. Produces a pass/fail table with evidence from screenshots at 375 and 1440 in light and dark.
---

# Delivery-app UX check (structure only, original brand)

The bar is "the best, easiest dispensary in the world; as robust as the leading delivery apps". The leading app's layout is documented
in `docs/ux-audit.md` as a **structure spec**; the visual brand is original Rapid Fire (`DESIGN_DELIVERY_STYLE.md`, `docs/fidelity-diff.md`,
`docs/app-feel.md`). Never use the reference's name, logo, copy, images, icons or its yellow. 

## What to check (each row: pass, fail or not applicable, with the evidence)

**Structure**
1. Header: sticky, delivery-address control, centred Rapid Fire logo, search and bag with count; every icon button has an accessible name (the reference lacks them; we must not).
2. Category tab strip and menu as stacked carousels with `(count)` links; subcategory and brand pages with filter chips and sort; filters never dead-end (zero results offers a clear-all and a relaxed result).
3. Tile anatomy: image well with fixed aspect ratio, strain label and size chips, name (two lines), brand, potency line only when real lab data exists (omit otherwise), full-width price/add button that becomes a quantity stepper.
4. Product detail opens over the menu with a shareable URL state (and exists as a normal page for SEO); size pills, price, honest stat tiles (only entered data), the "amounts are averages" note when potency shows, sticky add-to-bag on phones.
5. Bag: bottom sheet on phones, centred modal on desktop, steppers, subtotal, every cost shown before checkout, threshold nudges that are true ("$X to free shipping" from the real tiers), compliance notice area.
6. States: skeleton shaped like final content (no spinners for page loads), empty bag, empty search, sold out (hidden vs "sold out" is an owner decision), error with a way forward, offline page.

**Effort**
7. Count taps and screens from home tile to a placed order for: guest, signed-in with remembered address, reorder from history. Target the fewest possible; guest checkout works; 21+ is verified once per account and the gate does not repeat needlessly.
8. One-tap reorder, favourites, back-in-stock, visible rewards (display-only today), auto-applied deals where they exist.

**Feel**
9. Instant navigation (prefetch, cached catalog), view transitions with a cross-fade fallback, bottom sheets with drag-to-dismiss, focus trap, Escape and browser Back close overlays, optimistic bag with rollback and a toast, press states, reduced motion respected. Animate only transform, opacity, clip-path; never `transition: all`. Motion tokens come from `apps/storefront/motion.tokens.js`.

**Honesty and compliance**
10. Displayed price is the charged price; no lab, effect or health claim without staff-entered data; required warnings and the 21+ gate present; no dark patterns; nothing loads before the age gate. Defer wording to `california-cannabis-copy`.

**Performance** (budgets from `CLAUDE.md` Goal): TTFB under 200 ms (edge-cached HTML), LCP under 1.2 s, INP under 100 ms, CLS under 0.05, at most 150 KB gzipped JS per route, search results under 100 ms. Evidence: `next build` route table, `npm run lhci` in `apps/storefront` against a production build; if slow-4G LCP misses, report the number and which bytes are blocking.

**Accessibility**: WCAG 2.2 AA, tap targets at least 44 px, visible focus, screen-reader names, contrast at 4.5:1 for small text in both modes (the brand magenta with small white text needs a darker fill or near-black text), axe zero violations at 375 and 1440 in light and dark.

## Brand guard

Colours from the original Rapid Fire theme (magenta action, original badge and strain colours, light default plus original dark mode), Archivo and JetBrains Mono,
radius 6 to 8 px, flat (no glows or gradients). Any yellow action colour, third-party wordmark or copied sentence is a fail.

## Evidence and report

Capture with `storefront-browser-qa`. Table columns: check, page, viewport and theme, result, evidence (screenshot name or measured number), fix owner (usually
`storefront-app-experience-engineer`). Put failures that need a business rule (minimum order, sold-out display, free-shipping rules) into
`docs/owner-decisions.md` as questions rather than choosing. Real-device claims (iOS Safari install, haptics) are reported as not verified.
