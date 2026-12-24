---
name: storefront-browser-qa
description: Use to verify any changed storefront page or flow in a real browser the way the ship gate requires - 375 and 1440 wide, light and dark, service worker out of the way, console and network clean, axe with zero violations - and to drive a checkout end to end with the local test provider. Tool-agnostic, it works with the in-app browser pane, Claude in Chrome, or a Chrome started with a debugging port.
---

# Storefront browser QA

Evidence for `rapidfire-ship-gate` section 2.1 and 2.3. No extra install is required: `axe-core` is already in the repo's `node_modules`.

## Set up (once per lane)

1. Backend must answer on 9100 (`curl -s -o /dev/null -w '%{http_code}' http://localhost:9100/health`) and the storefront on 8000 (or your worktree port 8100+).
   Never use or probe 9000. Do not start a second `medusa develop`.
2. Use your lane's own browser profile or tab, so the age cookie, bag and login do not mix with another lane (`rapidfire-parallel-lanes`).
3. Pass the age gate the way a shopper does (or set the `rf_age_ok` cookie for repeat runs). Test both states when the change concerns the gate.
4. Unregister the service worker and clear caches before judging a page (caches are keyed by build id and will show yesterday's page):
   `navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister()))`, then `caches.keys().then(k => k.forEach(n => caches.delete(n)))`, hard reload.

## Capture matrix

For each changed route: 375 x 812 with touch/mobile emulation and 1440 x 900; light and dark (emulate `prefers-color-scheme`, and use the header toggle once).
That is four captures per route. Name them `<route>-<width>-<light|dark>.png` in your scratchpad (never in the repo; delete any capture showing PII).
Use `read_page` / text extraction for structure and a screenshot for the look; look at the console and the network list, not only the picture.

## Axe (zero violations)

Inject `node_modules/axe-core/axe.min.js` into the page (read the file and evaluate it, or add a script tag from a local static server), then run
`await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"] } })` and report `violations.length` plus rule ids and the
first node for each. Run it on every capture state, including an open sheet or modal. Contrast failures in dark mode are the usual miss.

## Checks while you are there

- Console: no errors or warnings from our code; network: no failed requests, no calls to port 9000, no requests to analytics hosts before the age gate or when tracking is off.
- Layout: no horizontal scroll at 375, tap targets at least 44 px, focus ring visible by keyboard, Escape and Back close overlays, reduced motion honoured.
- Prices on tiles, product page, bag and order match the store API's `calculated_price` (`curl` 9100 with the publishable key; read-only).
- Stale data: the fetch cache, service worker and `/_next/image` can all show old values; confirm at the source first, then the page, and say which layer you looked at.

## Checkout drive (local only)

Needs `ALLOW_TEST_PAYMENT_PROVIDER=true` in the local `apps/backend/.env` and a restarted supervisor. Tag your cart and test customer with your lane name in a non-PII field.
Walk: add to bag, change a quantity, apply a promotion if relevant, address, shipping tier at the thresholds ($99, $149), 21+ attestation, each payment method you touched, place the order, confirmation page, order email text in the dev log.
Verify afterwards with read-only `psql`: totals to the cent, stock moved the expected amount (pool items consume `round(size / smallest)`), payment status honestly "Authorized" for manual rails, the age hook refuses a hand-written record.
Then remove the test cart, order, customer and reservations, confirm counts match the start, and turn the flag back to how you found it. A check that only passed because the test provider was on does not prove the real path: say so.

## Report

Routes and states captured, axe result per state, console and network findings, price and stock cross-checks, checkout result, data removed, and what was not verified
(real card gateway, real chain, real Cash App, real devices).
