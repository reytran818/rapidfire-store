# Mobile presentation and sign-out regression

These checks use WebKit iPhone 15 and short iPhone SE profiles, Chromium at 375 px,
and Chromium desktop at 1440 px in light and dark,
with one worker, no retries, blocked service workers and no traces or videos.
The sign-out flow stops at the 21+ tick of the checkout. No check selects or enables a payment provider.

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
reloads, checks that the Cart tab is empty again, fills a fresh guest bag through the same UI, opens it from the
Cart tab, checks that its checkout link becomes usable, and opens the checkout. It then enters synthetic address fields,
selects the existing shipping option and focuses the 21+ tick without setting it.
An unavailable account, unavailable catalog product or unresolved bag fails the test.
Payment, order placement and native Safari toolbar behavior require separate verification.

The presentation test also checks 375 and 390 px pages, rail counts, fixed header
visibility, delivery-address access, search and address focus. The bag regression
checks the tab bar with its cart count (the floating "View cart" bar is gone, owner question 57),
uncut labels, reserved bottom space, promo input focus and the focus of every checkout field.

A pending-quantity case opens the cart page, holds a quantity change in flight and
checks that the totals are marked as being updated and that the page still fits the
device. The request is released and the new subtotal must arrive before teardown.

Every test hides the development server's own badge, which can lie on a button, and
fails on a script error of the page (`../watch-page.ts`).

The shop is light until a visitor picks dark in its menu; the device's own preference
does not count. So the dark projects save that choice before the first page opens, and
every test ends by checking that the page still has the theme its project is named after.

The notices test (`notices.spec.ts`) shows the "Add to home screen" card on a product page, in the cart and on an open
deal, and checks that it leaves Add to cart, Checkout and the bundle receipt free and can be closed. It also takes a
product out in its sheet and in the cart, taps "Undo" there, and scrolls the cart page to its last line. It needs an active
deal and a first product with two sizes in stock, but no account and no order.

The first field test (`first-field.spec.ts`) opens the search and the delivery address three times each, at 390 px and at 1440 px
with a mouse, in both engines. The field must have the cursor when the tap ends and keep it, it must take what is typed, and
closing must give the focus back to the button. On a phone held sideways and on one 320 px wide the address waits for a tap. The
test sets these sizes itself and leaves the motion on, so it runs in the light projects of iPhone 15 and Chromium 375 only. It taps
once the shop has loaded the code of its overlays. These browsers open no keyboard: whether an iPhone does needs a look at a real
one. It needs no account, cart or order.

The layout suite preserves each project's viewport, including the SE's native short height.
It requires separate empty and UI-populated carts, an open deal builder, an open product sheet and a rendered order
confirmation, as well as the catalog, account, content, search and delivery states.
Supply `MOBILE_CONFIRMATION_PATH` for an isolated synthetic order's
`/us/order/<id>/confirmed` route and ensure an isolated active deal is available.
Missing fixtures fail the run; they never skip those surfaces. Do not enable a
payment provider or a business rule to satisfy these checks. A lane without an
approved order fixture must report confirmation coverage as unverified.
Screenshots are saved for every layout state under `LANE_OUT/shots`.

The tab bar assertion checks the bar and its four tabs against all visual viewport
edges, including viewport offsets, and requires tabs of at least 44 px that do not
overlap. Unit regressions cover off-screen elements, overlaps, cut labels, a
keyboard-sized visual viewport and insufficient reserved space:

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
and UI population followed by cart readiness at 375 and 1440 px.
They stop before layout and axe, so fixture markup cannot substitute for the live
surface matrix above. They require neither a database nor a running storefront.
`npm run verify` loads this file too, but skips its tests: it has no lane Chrome.
