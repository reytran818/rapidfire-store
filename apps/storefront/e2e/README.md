# Checkout end-to-end tests

Run from the repository root with `npm run test:e2e`. This is separate from `npm run verify`.
The suite is test tooling and has no new shopper or admin screen.

There are 16 scenarios in two projects: WebKit with the iPhone 15 device preset and Chromium at
1440 x 900. Each scenario gets a fresh browser context. One worker, no retries and a failure limit of
one keep resource use small and expose failures rather than hiding them.

## Requirements and commands

Use an authorized, catalog-only test lane. This runner is deliberately restricted to the
`rl_e2e_checkout_tests_3` database at loopback port 5432, Redis database 3 at port 12990, backend port
12030 and storefront port 12031. Both application ports must be vacant. The runner starts the
services with `lane-dev`, binds them to loopback and stops only its own process groups afterwards.
It never starts the storefront scripts that bind port 8000.

The existing backend lane environment must already contain `ALLOW_TEST_PAYMENT_PROVIDER=true`.
The runner never enables that flag or writes an environment file. A lane with the flag disabled
cannot execute checkout tests. Application URLs may use `localhost` or `127.0.0.1` at the lane ports.
The publishable key must belong to the clone's sales channel. All existing schema migrations and
the normal store/shipping bootstrap must already be present; the runner performs no migration,
import, reset or shipping-price edit.

The host must already provide the pinned Playwright test package and browser binaries.
WebKit also needs the host's operating-system libraries; this suite installs no packages or browsers.
On the build server, use the heavy-command lock:

```sh
lane-heavy npm run test:e2e
lane-heavy npm run test:e2e -- --project=webkit-iphone-15
lane-heavy npm run test:e2e -- --grep=crypto
```

Listing and safety checks launch no browser or application and touch no database. The second
command is also a stage of `npm run verify`:

```sh
npm run test:e2e -- --list
node --test --test-concurrency=1 apps/storefront/e2e/*.test.cjs
```

**Runtime:** 34 minutes for both projects (measured on 2026-12-26), of which about 10 minutes are
real waiting in each project's Cash App scenario. The payment-received subscriber deliberately
suppresses email for captures within ten minutes of placement. The suite waits for that window;
it does not rewrite order dates, change the subscriber or mock the clock. Catalog caching can add
another minute at the start of each project.

## Coverage

- Entry age gate, focus containment, Escape and the age cookie.
- Browse to product sheet, explicit size choice, add to bag and guest checkout at $98.99, $99 and $149,
  selecting $12.99, $3.99 or zero shipping from item totals after promotions and applicable item tax,
  the 21+ tick, test payment and confirmation. With no item tax the three prices select those tiers respectively.
  The checkout is one screen: address, delivery and the 21+ record are saved while the shopper goes on, and the payment
  opens with the press on Place order. Scenarios that need an open payment without an order open it through the store API.
- No order without the 21+ tick, and refusal of forged age metadata at cart completion.
- Account claim for a verified synthetic imported customer, asserting the local notification's link
  and the same successful row in the masked admin email log. Guest checkout does not automatically
  generate an imported-account claim email, so those are separate scenarios.
- Rewards enabled through the admin API, credit redeemed in the bag and checkout, identical cart,
  payment collection, session, order, confirmation and email totals, and earning only after capture.
  Expected amounts come from declared fixture prices, shipping, promotion discounts, configured applicable
  tax rates, payment-method rates and store credit in integer cents, independently of reported totals.
- First-order shipping enabled through the admin API, then a second order by the same buyer charged
  the normal shipping tier.
- Crypto discount plus store credit before quoting, exact stablecoin base units plus the actual dust
  offset, matching UI amount and no verified payment or chain submission. The unverified session is also
  submitted directly to `completeCartWorkflow` and must refuse completion.
- Cash App fee, fee-inclusive instructions and link amount, honestly authorized order, staff Mark paid
  through the admin API, duplicate capture and payment-received email in the local log.
- Mix-and-match builder, server quote, signed bundle lines and completed order; a test-specific 20%
  promotion whose uncapped $120 discount is capped at $100 before payment.
- Direct workflow refusal of stale payment pricing (changed fee rules and a one-cent session mismatch), store credit switched off after reservation, and an
  authorized Cash App session holding a canceled payment. Every refusal checks the expected reason,
  no new orders or reservations, no completed cart and no order-cart link. Error text and cart bodies
  never leave the fixture process for these checks.

## Isolation and cleanup

The first fixture command refuses existing customers, carts, orders, payment collections, staff,
auth identities, staff flags or other mutable shopper/payment rows. It makes a catalog-only `pg_dump` backup before
writing anything. Fixtures use only synthetic addresses and `example.com` emails. Passwords are
generated per process, used in memory and never saved. Test products have managed stock and explicit
prices for the exact boundaries; they contain no potency, effects, lab values or marketing claims.

The backend fixture is a pipe-only `medusa exec` script in this directory, with no new HTTP endpoint.
It creates a test admin and a draft test bundle. Test setup enables providers and business switches
using authenticated admin API calls. Every settings mutation registers its restoration before the
request. Teardown restores the API settings, cancels test orders through the real workflow, removes
new mutable module rows and links (including cancellation-created textual staff flags), restores the original rewards enablement timestamp, and checks
that the tracked row IDs match the baseline, including soft-deleted rows. Suite fixtures are removed
when each project finishes. The suite also checks reservations after guest and bundle orders and
compares original stock levels after cleanup. A cleanup failure fails the run.

**The first test owner stays.** The shop never loses its last owner, and its database enforces that. The staff account the
suite makes first on a fresh copy (`checkout-admin-<random>@example.com`) therefore stays there. Its rows count as part of
the baseline, and the next project or run accepts exactly that account and still refuses any other staff.

**Pages are built before the first test.** The development server builds a page on its first visit and then reloads
whichever page is open, which would interrupt a test. The runner opens every page the tests use once before it starts
Playwright. The tests also hide the badge the development server puts over a corner of the page.

**"opened again" in the log** is no fault of the shop that is built. In WebKit the page a test leaves can be loaded once more, over
the page the test opens; the build repairs that, the development server does not. `watch-page.ts` then opens the page again.

**Retained append-only history:** admin writes create immutable `staff_audit_entry` security history;
stock changes create immutable `inventory_movement` history. The suite baselines both counts, preserves
both ledgers, and discloses `retained_audit_rows` and `retained_inventory_rows` in the cleanup result and
`cleanup-summary.json`. It never disables either trigger or invokes retention/reset scripts. Mutable
fixture rows must all return to baseline; retained append-only rows are disclosed rather than deleted.

Artifacts, the catalog-only backup and an ID/settings-only cleanup journal go in this lane's `out/e2e`
scratch directory outside the repository, resolved from this lane worktree. No trace,
video, screenshot, password or email body is saved there. The mail RPC returns only identifiers,
status, monetary fields and boolean link checks, so failed assertions cannot print mail bodies. Playwright's disposable results directory
is separate from the backup and journal. If a process is forcibly terminated during
cleanup, the journal remains for inspection; the next run refuses leftover shopper data. There is no
automatic database restore or destructive recovery command.

## No external services

Preflight refuses real payment, wallet, email or AI keys/recipients and configured tracking, including
GA4, Clarity, Meta, TikTok, fingerprint and consent variables read by the storefront.
The runner inspects backend `.env`, every Next development env file (`.env.development.local`,
`.env.local`, `.env.development`, `.env`) and the inherited environment separately before startup.
Each source must pass even when a higher-priority source masks it with a blank or disabled value.
Next file precedence is preserved when assembling the child environment. Children are forced to
`NODE_ENV=development`; the backend's development loader reads `.env` only. A nonempty
`DOTENV_KEY` is refused, preventing dotenv from loading an encrypted `.env.vault` instead.
Email is forced to the local provider. After preflight, nonfunctional Cash App and burn-address crypto
fixtures and a dummy explorer key are injected only into the child processes. Stablecoin pricing needs
no FX service, no transaction hash is submitted, and the Cash App link is asserted without opening it.
No real provider is contacted or configured. Rewards, discounts and deals return to their prior state;
affiliate and lifecycle programs remain off.

Both services and the fixture bridge load a socket/fetch guard that allows only the lane app ports,
its PostgreSQL port and its Redis port. Browser HTTP and WebSocket requests outside the two app ports
are blocked. Service workers are disabled. Existing remote catalog images can consequently be absent;
the synthetic fixture products have no external image assets. Browser profiles use the lane scratch
directory and debugging pipes instead of additional TCP ports.

## Verification status

All 32 tests, the 16 scenarios in both browsers, passed on 2026-12-26 on an authorized lane with
synthetic data. The scenario definitions can be listed and the safety assertions run without enabling
payments. A script error on a page fails the test it appears in, and so does an error page that a visitor would read while
leaving a page (`watch-page.ts`).
This suite is not a claim of real-device Safari, live card, Cash App or chain-payment verification.

## Review regressions

- Finding 1: `safety.test.cjs` refuses GA4 and Clarity IDs independently of the tracking switch,
  plus every other storefront tracking variable. `run.test.cjs` exercises tracking and credential
  refusal in all four Next development files and backend `.env`, including masked values, and proves disabled payments are refused
  before browser dependency resolution or service startup.
- Finding 2: `fixture-server.test.cjs` exercises cancellation-created staff flag cleanup, refuses
  a leftover flag and discloses both retained append-only history counts.
- Finding 3: the fixture mail RPC regression proves private text stays in the fixture; monetary
  parsing regressions reject missing, duplicate and malformed totals without returning the body.
- Finding 4: `money.test.cjs` executes the checkout helpers against mutually consistent overcharged
  totals and a retained credit line. The integer oracle also covers tax, promotions and both payment
  adjustments. The tax profile regression reads configured rates separately from cart amounts.
- Finding 5: direct refusal scenarios in `checkout.spec.ts` call the real completion workflow.
  Fixture command regressions check each refusal, simulated bypasses and an orphan reservation.
  These isolated command tests substitute module services and workflows; they do not replace the
  required live checkout run on an authorized lane.

## Latest review fixes

- Environment-file refusal regressions cover the full development-loader file set and masking by
  inherited values, before browser resolution, service startup or database access.
- `money.test.cjs` drives the shipping helper at all three tiers with 5% shipping tax, checks a
  one-cent mismatch is refused, and drives payment adjustment/UI assertions with 7.25% item tax,
  5% shipping tax and store credit. Wrong tax-free adjustments are refused.
- Tier expectations derive independently from fixture prices, promotion discounts and configured item tax,
  never reported cart item totals. Every shipping caller uses this calculation, including repeat buyers
  and completion refusals. Only the explicit first-order shipping promotion waives the normal tier.
  New regressions cover tax crossing both thresholds, discounts crossing back down, rounding at each
  threshold, credit/payment adjustments leaving tiers unchanged, and one-cent shipping mismatches.
- `scenarios.test.cjs` executes the actual guest-tier, crypto, Cash App, bundle and capped-promotion
  callbacks plus repeat-buyer and completion-refusal callbacks at zero, 7.25% and synthetic 60% item tax,
  with 5% shipping tax. The real shipping helper runs inside these callbacks; only transport and browser
  operations are substituted. The synthetic rate proves callers handle crossing the free-shipping tier. Bag prices and capped discounts use tax-exclusive subtotals;
  final item totals, shipping totals and adjustments use the configured-tax oracle. Rewards earning
  remains tax-exclusive by design. These isolated tests substitute browsers and transports, so they
  establish assertion coverage rather than a successful application checkout.

Database connections are validated again where they start: native `pg_dump` and `psql`
launches require an explicit lane URL, reject connection overrides and use a minimal environment.
The fixture backup passes `--dbname` directly, never inherited `PGDATABASE`. All inherited
`PG*` configuration, including `PGHOSTADDR` and service-file settings, is refused. Backend and
fixture children preload the guard; every Node `pg` connection checks its resolved parameters
and active client fields. Native Node `pg` clients are refused. Isolation regressions use inert
children and clients, need no lane environment variables and open no database connection.
