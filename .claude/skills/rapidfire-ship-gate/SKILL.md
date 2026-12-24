---
name: rapidfire-ship-gate
description: Use before saying any Rapid Fire work is done, before a commit, and before handing back to the owner. Defines what counts as done for this store (npm run verify green, browser check at 375 and 1440 in light and dark with axe clean, rapidfire-reviewer for money, checkout, stock, auth and privacy, end-to-end checkout through completeCartWorkflow when checkout changes, test data removed, owner decisions parked) and lists the specific ways work here has claimed done and been wrong.
---

# The Rapid Fire gate

Discipline first: evidence before assertions. Read the output of every command you cite. "It should work" is not a report.
This skill says what evidence counts in this repo. Repo rules live in `CLAUDE.md` (section "Rules that protect money and
compliance") and `DECISIONS.md`; harness overview in `.claude/HARNESS.md`.

## 1. The scripted gate

```bash
npm run verify              # backend tsc, backend lint, backend unit tests, storefront tsc, storefront lint
npm run verify -- --full    # plus the storefront production build (private NEXT_DIST_DIR, removed afterwards)
```

It fails fast with a summary. Run it from the repo root; it uses the root `node_modules/.bin` so it works when npm
workspaces misbehave. Read the exit code and the summary line (`VERIFY GREEN` / `VERIFY RED`).

- A red stage in code you did not touch (another lane's in-progress work): report it with the stage and first error, do not
  fix it, and do not call your work gated. Run the stages for your own surface (`--only "backend typecheck"`, etc.) and say
  plainly that the full gate was red for an outside reason.
- `--full` is required when you change anything that affects the build: next.config, middleware, layouts, server actions,
  route segments, caching, images, the service worker, or dependencies. It needs the backend running on 9100 (static
  generation fetches the catalog). It never touches the dev server's `.next`.
- `--backend-build` (`medusa build`) deletes `apps/backend/.medusa`, which the running dev server and backend typecheck read.
  Only run it inside a worktree. Use it when changing `medusa-config.ts`, modules, admin extensions, or file storage config.
- A green unit run is not a typecheck and not a behaviour check. Jest here transpiles with SWC, so type errors are invisible to it.

## 2. What else must be true before "done"

1. **Browser check of every changed storefront page**, at 375 px and 1440 px, light and dark, with an axe run that reports
   zero violations (WCAG 2.2 AA is a goal in `CLAUDE.md`, not a nicety). Use your own lane's Chrome debugging port and
   scratchpad (see `rapidfire-parallel-lanes`). Hard reload and unregister the service worker first: its caches are keyed by
   build id and will show you yesterday's page. Look at the console and network tabs, not only the picture.
2. **Reviewer pass**: run the `rapidfire-reviewer` agent for anything touching payments (crypto, Cash App, OctoSwitch), checkout
   and cart completion, stock and inventory, auth and social sign-in, money arithmetic, customer data or metadata exposure,
   tracking and privacy, imports, deploy scripts. For compliance wording or tracking changes also run
   `compliance-and-privacy-reviewer`. Fix or park every finding; do not skip a "high" because it looks unlikely.
3. **Checkout changes** (anything in cart, shipping, promotions, payment sessions, the checkout hook, age check, order email):
   complete a real cart end to end through `completeCartWorkflow` in the local environment, for each provider you touched
   (`ALLOW_TEST_PAYMENT_PROVIDER=true` in the local `.env` only, never on a server). Check: totals to the cent against the
   cart, age hook refuses a forged record, stock moved the right amount, the order email text, payment status honestly
   "Authorized" for manual rails. A route that completes carts some other way is a bug (Rule 2).
4. **Test data removed**: carts, orders, customers, visitors, price list edits, reservations, uploaded files, claims you
   made on the board. `psql rapidfire_medusa` read-only to confirm counts match before and after. Never delete data without
   `pg_dump -Fc rapidfire_medusa` first.
5. **Owner decisions parked, never guessed**: anything in `docs/owner-decisions.md` (email provider, tax, shipping rules,
   crypto discount, affiliates program defaults, tracking consent mode ...) stays at its documented current behaviour.
   New questions go to the end of that file as an append-only edit (re-read before editing). Do not enable payment providers,
   tracking, affiliates or social sign-in "to test" in a way that persists.
6. **Memory updated in the same change**: new behaviour that a future agent would otherwise break goes in `CLAUDE.md` (or
   `DECISIONS.md` if expensive to re-litigate); new debt in `docs/tech-debt.md`; new env vars in `apps/backend/.env.template`.
7. **Performance budgets** for storefront changes (`CLAUDE.md` Goal): LCP, INP, CLS, 150 KB gzipped JS per route. The
   `next build` route table is the cheap check; `npm run lhci` in `apps/storefront` against a running production build is the
   real one.

## 3. Known ways work here claimed done and was wrong

- **Flaky random-value tests.** The crypto dust offsets are random; a test asserted a display amount without allowing trimmed
  trailing zeros and failed one run in some. Any test touching random, time, or ledger-ordered values: run it 10 times
  (`npm run test:unit -- <path> --runInBand` in a loop) before claiming it stable. Fix the test, never retry until green.
- **Next's fetch cache serves stale data after DB changes.** Catalog listings are cached (`revalidate: 60`, tag `catalog`);
  the service worker and `/_next/image` add more layers. After you change a price, stock, price list or product in the
  database, the storefront can show the old value for a minute or more and "my fix didn't work" or "it works" are both
  unreliable. Confirm the truth at the source first (`curl` the store API on 9100 with the publishable key, or a read-only
  psql query), then the page with a hard reload and the worker unregistered, and say which layer you looked at.
- **In-memory state breaks with 2 PM2 instances.** Production runs two Medusa processes. Rate limits, caches, search snapshots,
  OAuth state, locks and counters that live in process memory work perfectly on the dev box and fail in production (see "File storage", "Social sign-in" and "Smart search" sections). Any new state must be in Postgres, or Redis
  via the Medusa modules, or explicitly documented as per-process with its failure mode. Say which in the report.
- **Server action errors are hidden in production.** Next redacts the message of a thrown server action error in a production
  build, so a form that shows the reason in `next dev` shows a generic failure for shoppers. Return
  `{ ok: false, message }` from actions that shoppers see, and check it in a production build (`--full` plus
  `npm run start`), not only in dev.
- **React 18 / 19 split.** The root pins `react@18.3.1` (Medusa admin) and the storefront uses 19. `next build` only works through
  `npm run build` / `npm run start` in `apps/storefront`, which preload `scripts/one-react.cjs`. A bare `next build`
  or a new dependency that imports react from the root dies with minified error #31. Storefront types resolve through `paths` in
  its tsconfig. Do not "fix" it by upgrading or deduping React without the owner.
- **CLAUDE.md drift.** The file is 1,000+ lines and agents act on it. Behaviour changes without a matching edit make the next
  agent re-break it; a stale line sends reviewers chasing ghosts. Change code and memory together and say what you updated.
- **Dev passes, production differs**: `medusa develop` keeps env loaded at start in its supervisor; the admin session is in
  memory; `pp_system_default` exists only locally. A check that only passed because the test payment provider or a dev-only
  default was on is not a check of the real path.
- **Reporting "tests pass" without the command.** Name the exact commands and exit status, and what you did not run.

## 4. The report

Files changed (paths), commands run with exit status, browser viewports/themes checked and the axe result, reviewer verdict and
what you did about each finding, test data created and removed, memory updated, **what was not verified and why**, owner
questions parked. Keep it short; do not hide a red gate behind prose.

## 5. This skill refuses to

- Call work done on unit tests alone, on a partial gate, or on dev-server behaviour alone for production-only concerns.
- Mark money, stock or age state correct on a client's word or a mocked provider.
- Push, deploy, or commit unless asked. Never touch port 9000. Never print `.env` or customer data.

Related skills (do not duplicate them): `systematic-debugging`, `test-driven-development`, `finishing-a-development-branch`,
`debug-optimize-lcp`, `rapidfire-parallel-lanes`.
