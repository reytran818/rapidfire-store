---
name: medusa-module-and-workflow
description: Use before writing or changing backend code in apps/backend - a custom module, model or migration, a workflow or step, a store or admin API route, a subscriber, a scheduled job, a payment provider, an admin page or widget, or a script run with medusa exec. Captures this repo's Medusa 2.21.2 patterns and the gotchas that have already cost time.
---

# Medusa patterns and gotchas in this repo

Backend is Medusa 2.21.2 in `apps/backend`, Postgres `rapidfire_medusa`, dev on 9100 (never 9000). Prefer the Medusa docs MCP and the
`medusa-dev` skills (`building-with-medusa`, `building-admin-dashboard-customizations`) when available, and the installed source under
`node_modules/@medusajs` over memory. `AGENTS.md` has the commands; `CLAUDE.md` has the domain. This file is the patterns between them.

## Where things go

- Business logic in **workflows** (`src/workflows`, steps with compensation); routes resolve and run them. Pure rules in
  `src/lib/<area>` as small functions with `__tests__/*.unit.spec.ts` beside them (Jest + SWC: green tests are not a typecheck).
- File-based API routes: `src/api/store/<path>/route.ts`, `src/api/admin/<path>/route.ts`. `/store/*` needs the publishable key;
  `/admin/*` has Medusa admin auth. Customer-scoped store routes check the token inside the route and take the customer from the
  token only, never from the body.
- Modules (`src/modules/<name>`: models, `service.ts`, `migrations`, `index.ts`) for owned tables. After a model change run
  `npx medusa db:generate <module>`; never edit an existing migration. A module must be registered in `medusa-config.ts` (shared file).
- Subscribers `src/subscribers`, jobs `src/jobs`, loaders `src/loaders`, module links `src/links`, one-off scripts `src/scripts`
  run with `npx medusa exec ./src/scripts/<file>.ts` (extra flags need `--` first: `... -- --confirm`).
- Admin extensions in `src/admin` use `@medusajs/ui` and existing page patterns; every async view has loading, empty and error states.
- Style is enforced: no semicolons, double quotes, 2 spaces, kebab-case files, and `@medusajs/eslint-plugin` rules are never disabled
  (a lint failure usually means the shape is wrong).

## Rules this repo adds

1. **One handler per workflow hook.** Checkout guards (age, production payment guard, Cash App guards) go through `runCheckoutGuards` in
   `src/lib/checkout-validation.ts`. Every cart completion goes through `completeCartWorkflow`; a path that completes carts another way is a bug.
2. **Shared files take small append-only edits**: `medusa-config.ts`, `src/api/middlewares.ts` (spread your route list, nothing else),
   `.env.template`. Claim a lane first (`rapidfire-parallel-lanes`). A per-route body limit exists only in `middlewares.ts`.
3. **Buyer-writable data is never trusted.** Cart metadata is writable by the shopper and is copied into order metadata; payment-session
   `data` is merged with client-sent keys. Server-owned keys are written on every write; decisions read only server-owned facts (HMAC
   signature, `custom_display_id`, ledger rows). Customer and order `metadata` is readable by the customer: no staff notes, no wholesale rendering.
4. **Public output is an allow-list.** Store responses are built through explicit field lists (`PUBLIC_STRAIN_PROFILE_FIELDS` in
   `src/lib/strain-profile-fields.ts`, `public-view.ts` in the crypto module, email view models). A new public column is added deliberately.
5. **State must work with two PM2 processes.** Process memory (caches, rate limits, snapshots, OAuth state) is per process. Use Postgres,
   Redis modules or the locking module (`Modules.LOCKING`), or document the per-process failure mode. The event bus hands an event to
   one process.
6. **Money**: Medusa uses decimal major units; legacy Convex data is integer cents (`/ 100` at the boundary); compute in integer cents, round half up once.
7. **Idempotent and dry-run first.** Scripts and jobs are safe to run twice; destructive scripts default to a dry run and need `--confirm`.
   Sends and ledger writes carry a stable idempotency key. `pg_dump -Fc rapidfire_medusa` before any write that deletes or rewrites data.
8. **Providers are default deny.** A payment, email, auth or file provider registers only when its env is complete; `pp_system_default`
   exists only with `ALLOW_TEST_PAYMENT_PROVIDER=true` outside production, and the validate hook refuses it regardless of the UI.
9. **Cron is server time** and the VPS is not in Los Angeles: jobs that act at a Los Angeles hour use the window helpers (`isBuildWindow`, `isBriefWindow`).
10. **Secrets from env only**; document new variables in `apps/backend/.env.template`; never print `.env`. Logs carry ids and counts, not emails, IPs or tokens.

## Known Medusa traps here

- `query.graph` returns empty `options.values` for imported products: read option values through the product module.
- Updating a product's variants with a partial list deletes the unlisted ones: always pass every variant.
- Order `items.quantity` is null unless paginated: read `items.detail.quantity`.
- Medusa deep-merges JSON columns on update: a removed key survives. Replace rows in one transaction under an advisory lock when removal matters.
- A payment collection's capture, a cancel and a refund interact: cancelling after a capture refunds it (see the Cash App and crypto rules in `CLAUDE.md`).
- `medusa develop` keeps the env it loaded in its supervisor; restart the supervisor after removing variables. Routes, workflows and
  subscribers hot reload; config, modules and migrations need a restart (ask the coordinator, never start a second one).
- Medusa does not verify emails: never link an existing customer or auth identity by email alone.

## Verify

Failing unit test first for pure logic; `npm run verify` from the repo root; for routes, `curl` against 9100 with the publishable key
(never 9000) and read-only `psql`; remove test rows after. Money, stock, auth and privacy changes go to `rapidfire-reviewer`.
