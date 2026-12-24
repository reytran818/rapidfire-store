# Mobile presentation and sign-out regression

These checks use WebKit iPhone 15 and short iPhone SE profiles, Chromium at 375 px,
and Chromium desktop at 1440 px in light and dark,
with one worker, no retries, blocked service workers and no traces or videos.
The sign-out flow stops at the checkout date-of-birth form. No check selects or enables a payment provider.

Run against an isolated catalog-only lane with its backend and storefront already running.
Supply `LANE_STOREFRONT_PORT` (12000 to 12999), `LANE_OUT` (outside the repository),
and a synthetic account through `MOBILE_TEST_EMAIL` (example.com only) and
`MOBILE_TEST_PASSWORD`. Generate the password in the fixture process, keep it in
memory, and remove the account, its auth identity, created carts, cart addresses
and notification records after the run. Cart deletion can leave address rows behind.
Take a catalog-only database backup before creating fixtures. Do not use a real account.
`MOBILE_WEBKIT_EXECUTABLE` optionally selects a user-local WebKit launcher when
host libraries are unavailable. None of these test variables configures the application.

```sh
lane-heavy npx playwright test -c apps/storefront/e2e/mobile/playwright.config.ts
```

The regression fills an authenticated bag through the product sheet, signs out,
reloads, fills a fresh guest bag through the same UI, checks that its charged total
settles and its checkout link becomes usable, and opens the existing address step. It then enters synthetic address fields,
selects the existing shipping option and checks DOB focus without submitting an attestation.
An unavailable account, unavailable catalog product or unresolved bag fails the test.
Payment, order placement and native Safari toolbar behavior require separate verification.

The presentation test also checks 375 and 390 px pages, rail counts, fixed header
visibility, delivery-address access, search and address focus. The bag regression
checks the 52 to 56 px bar, uncut labels and Account tab, reserved bottom space,
overlay hiding, promo input focus and checkout address and DOB input focus.

A pending-quantity case holds the existing quantity action in flight, closes the
bag and checks that the unresolved mini-cart fits the device without exposing an
old total. The request is released and the bag must settle before teardown.

The layout suite preserves each project's viewport, including the SE's native short height.
It requires separate empty and UI-populated carts, an open deal builder, an open product sheet and a rendered order
confirmation, as well as the catalog, account, content, search and delivery states.
Supply `MOBILE_CONFIRMATION_PATH` for an isolated synthetic order's
`/us/order/<id>/confirmed` route and ensure an isolated active deal is available.
Missing fixtures fail the run; they never skip those surfaces. Do not enable a
payment provider or a business rule to satisfy these checks. A lane without an
approved order fixture must report confirmation coverage as unverified.
Screenshots are saved for every layout state under `LANE_OUT/shots`.

The compact-cart assertion checks the mini-cart, whole tab bar and Account target
against all visual viewport edges, including viewport offsets, and requires the
mini-cart to end above the tabs. Unit regressions cover off-screen elements,
overlaps, a keyboard-sized visual viewport and insufficient reserved space:

```sh
lane-heavy env -i PATH="$PATH" node --test apps/storefront/e2e/mobile/harness.test.cjs
```

These unit checks need no lane database or running service. They also guard the
browser matrix, retained short viewport and mandatory surface readiness checks.

Surface readiness is checked before layout, axe or screenshots. Product purchase
controls use the wrapper containing both the detail body and responsive footer.
Product pages and sheets require the title, size options and an add button or
quantity stepper. Deal builders require a populated product list and row controls;
loading, unavailable, error and empty shells cannot stand in for loaded content.
The populated cart is filled through the product page UI, waits for its quantity
mutation to settle, and requires an item with a visible quantity selector and visible
removal button identified by its accessible name, plus subtotal,
total and checkout link. The empty cart remains a separate earlier matrix state.
Unit regressions remove each required content/control in turn and assert rejection
before layout or axe, including product pages as well as sheets.

Responsive selector regressions additionally render the production ProductDetail,
AddToBagButton, Stepper, cart Item, CartItemSelect and DeleteButton trees into the
lane Chrome. Data and unrelated presentation are stubbed; locators and responsive
visibility are real, with breakpoints read from the storefront configuration.
Run after starting the lane Chrome, supplying only its debugging port:

```sh
lane-heavy env -i PATH="$PATH" LANE_CHROME_PORT="$LANE_CHROME_PORT" node --test apps/storefront/e2e/mobile/responsive-dom.test.cjs
```

These checks cover product pages and sheets, add buttons and existing-item steppers,
and UI population followed by cart readiness at 375 and 1440 px in both themes.
They stop before layout and axe, so fixture markup cannot substitute for the live
surface matrix above. They require neither a database nor a running storefront.
